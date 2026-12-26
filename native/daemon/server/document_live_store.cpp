#include "document_live_store.h"

#include "asset_references.h"
#include "folder_lock.h"
#include "save_json.h"
#include "save_sql.h"
#include "trigger_store.h"

#include "common/patch_engine.h"
#include "extras/extras_core.h"
#include "nodetool/daemon/transport.h"
#include "nodetool/daemon/wire/paths.h"
#include "script/script_core.h"
#include "storyboard/storyboard_core.h"
#include "timeline/timeline_core.h"
#include "workflow/workflow_core.h"

#include <algorithm>
#include <array>
#include <chrono>
#include <cmath>
#include <filesystem>
#include <fstream>
#include <limits>
#include <set>
#include <sstream>
#include <unordered_map>
#include <unordered_set>
#include <utility>

namespace nodetool::daemon::server::documentlive {
namespace {

namespace fs = std::filesystem;
namespace patch_engine = nodetool::document_cores::patch;
using nodetool::document_cores::extras::ExtraDocumentCore;
using nodetool::document_cores::extras::ExtraDocumentKind;
using savejson::Ordered;
using savesql::Cell;
using savesql::Row;
using savesql::Statement;
using store::Json;
using store::Refusal;
using wire::ErrorCode;
using script_core = nodetool::document_cores::script::ScriptDocumentCore;
using storyboard_core = nodetool::document_cores::storyboard::StoryboardDocumentCore;
using timeline_core = nodetool::document_cores::timeline::TimelineDocumentCore;
using workflow_core = nodetool::document_cores::workflow::WorkflowDocumentCore;

constexpr std::string_view kLiveFileMutationKind = "__doc_live_file__";

bool isLowerHex32(std::string_view s) noexcept {
    return s.size() == 32 && std::all_of(s.begin(), s.end(), [](char c) {
        return (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f');
    });
}

bool isLowerHex64(std::string_view s) noexcept {
    return s.size() == 64 && std::all_of(s.begin(), s.end(), [](char c) {
        return (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f');
    });
}

std::string bytesToHex(std::string_view bytes) {
    static constexpr char kHex[] = "0123456789abcdef";
    std::string out;
    out.reserve(bytes.size() * 2U);
    for (const unsigned char b : bytes) {
        out.push_back(kHex[b >> 4U]);
        out.push_back(kHex[b & 0x0FU]);
    }
    return out;
}

std::string_view tableFor(std::string_view canonicalKind) noexcept {
    if (canonicalKind == "workflow") return "nodetool_workflows";
    if (canonicalKind == "timeline") return "timeline_sequences";
    if (canonicalKind == "script") return "scripts";
    if (canonicalKind == "storyboard") return "storyboards";
    if (canonicalKind == "image_document") return "image_documents";
    if (canonicalKind == "application") return "applications";
    if (canonicalKind == "jsscript") return "js_scripts";
    if (canonicalKind == "game") return "games";
    if (canonicalKind == "model3d" || canonicalKind == "text-document") return "nodetool_assets";
    return {};
}

std::string_view refDocTypeFor(std::string_view canonicalKind) noexcept {
    if (canonicalKind == "workflow") return "workflow";
    if (canonicalKind == "timeline") return "timeline";
    if (canonicalKind == "script") return "script";
    if (canonicalKind == "storyboard") return "storyboard";
    if (canonicalKind == "application") return "application";
    if (canonicalKind == "jsscript") return "jsscript";
    if (canonicalKind == "image_document") return "sketch";
    return {};
}

std::int64_t undoLimitFor(std::string_view canonicalKind) noexcept {
    return canonicalKind == "image_document" ? kSketchUndoLimit : kDefaultUndoLimit;
}

std::string_view requireCanonicalKind(const Json& input) {
    const std::string raw = store::stringOf(input, "kind");
    const auto norm = normalizeKind(raw);
    if (!norm) {
        throw store::refuse(ErrorCode::Validation, "unknown live document kind: " + raw);
    }
    return *norm;
}

std::string requireId(const Json& input) {
    const std::string id = store::stringOf(input, "id");
    if (id.empty()) {
        throw store::refuse(ErrorCode::Validation, "id is required");
    }
    return id;
}

std::string requireMutationId(const Json& input) {
    const std::string mut = store::stringOf(input, "mutationId");
    if (!isLowerHex32(mut)) {
        throw store::refuse(ErrorCode::Validation, "mutationId must be 32 lowercase hex characters");
    }
    return mut;
}

std::int64_t requireNonNegativeInt(const Json& input, const char* key) {
    if (!input.is_object()) {
        throw store::refuse(ErrorCode::Validation, std::string(key) + " must be a non-negative integer");
    }
    const auto it = input.find(key);
    if (it == input.end() || !it->is_number_integer()) {
        throw store::refuse(ErrorCode::Validation, std::string(key) + " must be a non-negative integer");
    }
    const std::int64_t value = it->get<std::int64_t>();
    if (value < 0) {
        throw store::refuse(ErrorCode::Validation, std::string(key) + " must be a non-negative integer");
    }
    return value;
}

std::optional<std::int64_t> optionalNonNegativeInt(const Json& input, const char* key) {
    if (!input.is_object()) return std::nullopt;
    const auto it = input.find(key);
    if (it == input.end() || it->is_null()) return std::nullopt;
    if (!it->is_number_integer()) {
        throw store::refuse(ErrorCode::Validation, std::string(key) + " must be a non-negative integer");
    }
    const std::int64_t value = it->get<std::int64_t>();
    if (value < 0) {
        throw store::refuse(ErrorCode::Validation, std::string(key) + " must be a non-negative integer");
    }
    return value;
}

bool optionalBool(const Json& input, const char* key, bool fallback = false) {
    if (!input.is_object()) return fallback;
    const auto it = input.find(key);
    if (it == input.end() || it->is_null()) return fallback;
    if (!it->is_boolean()) {
        throw store::refuse(ErrorCode::Validation, std::string(key) + " must be a boolean");
    }
    return it->get<bool>();
}

// Canonical deterministic JSON stringification (sorted object keys) matching
// `computeDocumentRequestHash` in `packages/document-services/src/backend/workspace-backend.ts`.
std::string canonicalJson(const Json& value) {
    if (value.is_null()) return "null";
    if (value.is_boolean() || value.is_number() || value.is_string()) return value.dump();
    if (value.is_array()) {
        std::string out = "[";
        for (std::size_t i = 0; i < value.size(); ++i) {
            if (i > 0) out += ',';
            out += canonicalJson(value[i]);
        }
        out += ']';
        return out;
    }
    // nlohmann::json object keys are already sorted lexicographically.
    std::string out = "{";
    bool first = true;
    for (const auto& [k, v] : value.items()) {
        if (!first) out += ',';
        first = false;
        out += Json(k).dump();
        out += ':';
        out += canonicalJson(v);
    }
    out += '}';
    return out;
}

std::string computeRequestHash(const Json& fields) {
    return wire::sha256Hex(canonicalJson(fields));
}

// Loads owned document row and checks normalized project_id against `scope`.
struct LoadedDoc {
    std::string kind;
    std::string table;
    std::string id;
    std::string projectId;
    std::int64_t revision = 0;
    std::int64_t schemaVersion = 0;
    std::string updatedAt;
    Row row;
};

LoadedDoc loadOwnedScoped(sqlite3* db, const std::string& userId, std::string_view canonicalKind,
                          const std::string& requestedId, const store::Scope& scope) {
    if (!scope.valid) throw store::invalidScope();
    const std::string table(tableFor(canonicalKind));
    if (table.empty()) {
        throw store::refuse(ErrorCode::Validation, "unknown document kind " + std::string(canonicalKind));
    }
    auto found = store::findOwned(db, table, userId, requestedId);
    if (found.refusal) throw std::move(*found.refusal);
    if (!found.row) {
        throw store::refuse(ErrorCode::NotFound, std::string(canonicalKind) + " " + requestedId + " not found");
    }
    const std::string rawProjectId = savesql::textOf(*found.row, "project_id");
    if (!scope.covers(userId, rawProjectId)) {
        throw store::refuse(ErrorCode::GrantDenied,
                            std::string(canonicalKind) + " " + requestedId + " is outside the session project scope");
    }
    LoadedDoc out;
    out.kind = std::string(canonicalKind);
    out.table = table;
    out.id = savesql::textOf(*found.row, "id");
    out.projectId = store::answeredProject(userId, rawProjectId);
    out.revision = savesql::integerOf(*found.row, "revision");
    out.schemaVersion = savesql::integerOf(*found.row, "schema_version");
    out.updatedAt = savesql::textOf(*found.row, "updated_at");
    out.row = std::move(*found.row);
    return out;
}

// Resolves the project/workspace folder for a loaded document (checking game workspace_id fallback).
std::optional<store::ProjectFolder> resolveDocumentFolder(sqlite3* db, const std::string& userId, const LoadedDoc& loaded) {
    if (auto folder = store::folderOf(db, userId, loaded.projectId)) {
        return folder;
    }
    if (loaded.kind == "game") {
        const std::string wsId = savesql::textOf(loaded.row, "workspace_id");
        if (!wsId.empty()) {
            Statement ws(db, "SELECT path FROM nodetool_workspaces WHERE id = ? AND user_id = ? LIMIT 1");
            if (ws.text(wsId).text(userId).row()) {
                std::error_code ec;
                const fs::path p = fs::canonical(wire::pathFromUtf8(savesql::textOf(ws.all(), "path")), ec);
                if (!ec && fs::is_directory(p, ec)) {
                    return store::ProjectFolder{loaded.projectId, p};
                }
            }
        }
    }
    return std::nullopt;
}

// Reads a file's raw bytes if it exists inside an authorized project folder.
std::optional<std::string> readFileInFolder(const fs::path& folder, const std::string& relPath) {
    if (relPath.empty()) return std::nullopt;
    const fs::path full = folder / wire::pathFromUtf8(relPath);
    if (!store::insideFolder(folder, full)) return std::nullopt;
    std::ifstream in(full, std::ios::binary);
    if (!in) return std::nullopt;
    std::ostringstream ss;
    ss << in.rdbuf();
    return ss.str();
}

std::optional<std::string> readProjectFileBytes(sqlite3* db, const std::string& userId,
                                                const LoadedDoc& loaded, const std::string& relPath) {
    const auto folder = resolveDocumentFolder(db, userId, loaded);
    if (!folder) return std::nullopt;
    return readFileInFolder(folder->folder, relPath);
}

std::string fileRelPathForAuthoritative(std::string_view canonicalKind, const Row& row) {
    if (canonicalKind == "game") {
        const std::string root = savesql::textOf(row, "source_root");
        if (root.empty()) return {};
        return root.back() == '/' ? (root + "draft.json") : (root + "/draft.json");
    }
    return savesql::textOf(row, "workspace_path");
}

Ordered unwrapInnerDocument(std::string_view kind, const Ordered& parsed) {
    if (kind == "script") {
        if (parsed.contains("document") && parsed["document"].is_object() &&
            !(parsed.contains("sections") && parsed["sections"].is_array())) {
            return parsed["document"];
        }
        return parsed;
    }
    if (kind == "storyboard") {
        if (parsed.contains("document") && parsed["document"].is_object() &&
            !(parsed.contains("shots") && parsed["shots"].is_array())) {
            return parsed["document"];
        }
        return parsed;
    }
    if (kind == "timeline") {
        if (parsed.contains("document") && parsed["document"].is_object() &&
            !(parsed.contains("clips") && parsed["clips"].is_array())) {
            return parsed["document"];
        }
        return parsed;
    }
    return parsed;
}

Ordered buildCoreEnvelope(const LoadedDoc& loaded, const Ordered& innerDoc) {
    Ordered env = Ordered::object();
    env["name"] = savesql::textOf(loaded.row, "name");
    if (const auto tl = savesql::optionalText(loaded.row, "timeline_id")) {
        env["timelineId"] = *tl;
    } else {
        env["timelineId"] = nullptr;
    }
    if (loaded.kind == "script") {
        if (const auto sb = savesql::optionalText(loaded.row, "storyboard_id")) {
            env["storyboardId"] = *sb;
        } else {
            env["storyboardId"] = nullptr;
        }
    }
    env["document"] = innerDoc;
    return env;
}

// Builds the live `document` object for a loaded row.
Ordered documentPayloadOf(sqlite3* db, const std::string& userId, const LoadedDoc& loaded) {
    if (loaded.kind == "workflow") {
        Ordered doc = Ordered::object();
        doc["name"] = savesql::textOf(loaded.row, "name");
        doc["description"] = savesql::optionalText(loaded.row, "description").value_or(std::string());
        const std::string tagsText = savesql::textOf(loaded.row, "tags");
        Ordered tags = tagsText.empty() ? Ordered::array() : Ordered::parse(tagsText, nullptr, false);
        doc["tags"] = tags.is_array() ? std::move(tags) : Ordered::array();
        const std::string settingsText = savesql::textOf(loaded.row, "settings");
        Ordered settings = settingsText.empty() ? Ordered::object() : Ordered::parse(settingsText, nullptr, false);
        doc["settings"] = settings.is_object() ? std::move(settings) : Ordered::object();
        const std::string access = savesql::optionalText(loaded.row, "access").value_or("private");
        doc["access"] = access.empty() ? std::string("private") : access;
        const std::string graphText = savesql::textOf(loaded.row, "graph");
        Ordered graph = graphText.empty() ? Ordered::object() : Ordered::parse(graphText, nullptr, false);
        if (!graph.is_object()) {
            graph = Ordered::object();
            graph["nodes"] = Ordered::array();
            graph["edges"] = Ordered::array();
        }
        if (!graph.contains("nodes") || !graph["nodes"].is_array()) graph["nodes"] = Ordered::array();
        if (!graph.contains("edges") || !graph["edges"].is_array()) graph["edges"] = Ordered::array();
        doc["graph"] = std::move(graph);
        return doc;
    }
    if (loaded.kind == "game") {
        const std::string rel = fileRelPathForAuthoritative(loaded.kind, loaded.row);
        if (const auto bytes = readProjectFileBytes(db, userId, loaded, rel)) {
            Ordered parsed = Ordered::parse(*bytes, nullptr, false);
            if (!parsed.is_discarded()) return parsed;
        }
        return Ordered::object();
    }
    if (loaded.kind == "text-document") {
        const std::string rel = fileRelPathForAuthoritative(loaded.kind, loaded.row);
        Ordered doc = Ordered::object();
        doc["name"] = savesql::textOf(loaded.row, "name");
        doc["content_type"] = savesql::optionalText(loaded.row, "content_type").value_or("text/plain");
        doc["content"] = readProjectFileBytes(db, userId, loaded, rel).value_or(std::string());
        return doc;
    }
    if (loaded.kind == "model3d") {
        Ordered doc = Ordered::object();
        doc["name"] = savesql::textOf(loaded.row, "name");
        doc["content_type"] = savesql::optionalText(loaded.row, "content_type").value_or("model/gltf-binary");
        doc["workspace_path"] = savesql::textOf(loaded.row, "workspace_path");
        doc["content_hash"] = savesql::textOf(loaded.row, "content_hash");
        doc["size"] = savesql::integerOf(loaded.row, "size");
        const std::string rel = fileRelPathForAuthoritative(loaded.kind, loaded.row);
        bool hydratedScene = false;
        if (const auto bytes = readProjectFileBytes(db, userId, loaded, rel); bytes && !bytes->empty() && bytes->front() == '{') {
            Ordered parsed = Ordered::parse(*bytes, nullptr, false);
            if (!parsed.is_discarded() && parsed.is_object() && parsed.contains("objects") && parsed["objects"].is_array()) {
                if (parsed.contains("version")) doc["version"] = parsed["version"];
                doc["objects"] = std::move(parsed["objects"]);
                if (parsed.contains("selectedTarget")) doc["selectedTarget"] = std::move(parsed["selectedTarget"]);
                hydratedScene = true;
            }
        }
        if (!hydratedScene) {
            if (const auto metaText = savesql::optionalText(loaded.row, "metadata"); metaText && !metaText->empty()) {
                Ordered meta = Ordered::parse(*metaText, nullptr, false);
                if (!meta.is_discarded() && meta.is_object() && meta.contains("model3d_scene") &&
                    meta["model3d_scene"].is_object()) {
                    const Ordered& scene = meta["model3d_scene"];
                    if (scene.contains("version")) doc["version"] = scene["version"];
                    if (scene.contains("objects") && scene["objects"].is_array()) doc["objects"] = scene["objects"];
                    if (scene.contains("selectedTarget")) doc["selectedTarget"] = scene["selectedTarget"];
                }
            }
        }
        return doc;
    }
    const std::string bodyText = savesql::textOf(loaded.row, "document");
    if (loaded.kind == "timeline") {
        Ordered doc = Ordered::object();
        if (!bodyText.empty()) {
            Ordered parsed = Ordered::parse(bodyText, nullptr, false);
            if (parsed.is_discarded() || !parsed.is_object()) {
                throw store::refuse(ErrorCode::Corrupt, loaded.kind + " " + loaded.id + " document column is not valid JSON");
            }
            doc = unwrapInnerDocument(loaded.kind, parsed);
        }
        if (!doc.contains("tracks") || !doc["tracks"].is_array()) doc["tracks"] = Ordered::array();
        if (!doc.contains("clips") || !doc["clips"].is_array()) doc["clips"] = Ordered::array();
        if (!doc.contains("markers") || !doc["markers"].is_array()) doc["markers"] = Ordered::array();
        if (!doc.contains("name") || !doc["name"].is_string()) doc["name"] = savesql::textOf(loaded.row, "name");
        const std::int64_t rowFps = savesql::integerOf(loaded.row, "fps");
        const std::int64_t rowWidth = savesql::integerOf(loaded.row, "width");
        const std::int64_t rowHeight = savesql::integerOf(loaded.row, "height");
        const std::int64_t rowDurationMs = savesql::integerOf(loaded.row, "duration_ms");
        if (!doc.contains("fps") || !doc["fps"].is_number()) doc["fps"] = rowFps > 0 ? rowFps : 30;
        if (!doc.contains("width") || !doc["width"].is_number()) doc["width"] = rowWidth > 0 ? rowWidth : 1920;
        if (!doc.contains("height") || !doc["height"].is_number()) doc["height"] = rowHeight > 0 ? rowHeight : 1080;
        if (!doc.contains("durationMs") || !doc["durationMs"].is_number()) {
            doc["durationMs"] = rowDurationMs >= 0 ? rowDurationMs : 0;
        }
        return doc;
    }
    if (bodyText.empty()) {
        if (loaded.kind == "script") {
            Ordered def = Ordered::object();
            def["cast"] = Ordered::array();
            def["sections"] = Ordered::array();
            return def;
        }
        if (loaded.kind == "storyboard") {
            Ordered def = Ordered::object();
            def["shots"] = Ordered::array();
            return def;
        }
        return Ordered::object();
    }
    Ordered doc = Ordered::parse(bodyText, nullptr, false);
    if (doc.is_discarded() || !doc.is_object()) {
        throw store::refuse(ErrorCode::Corrupt, loaded.kind + " " + loaded.id + " document column is not valid JSON");
    }
    return unwrapInnerDocument(loaded.kind, doc);
}

// Queries `DocumentHistorySummary` from `document_undo_entries`.
Json queryHistorySummary(sqlite3* db, std::string_view canonicalKind, const std::string& docId) {
    std::int64_t undoDepth = 0;
    std::int64_t redoDepth = 0;
    {
        Statement q(db, "SELECT state, COUNT(*) AS cnt FROM document_undo_entries WHERE kind = ? AND document_id = ? GROUP BY state");
        q.text(std::string(canonicalKind)).text(docId);
        while (q.row()) {
            const Row r = q.all();
            const std::string st = savesql::textOf(r, "state");
            const std::int64_t cnt = savesql::integerOf(r, "cnt");
            if (st == "applied") undoDepth = cnt;
            else if (st == "undone") redoDepth = cnt;
        }
        store::requireOk(db, q, "history summary count");
    }
    Json out = {
        {"canUndo", undoDepth > 0},
        {"canRedo", redoDepth > 0},
        {"undoLabel", ""},
        {"redoLabel", ""},
        {"undoDepth", undoDepth},
        {"redoDepth", redoDepth},
    };
    if (undoDepth > 0) {
        Statement top(db, "SELECT seq, label, mutation_id FROM document_undo_entries "
                          "WHERE kind = ? AND document_id = ? AND state = 'applied' ORDER BY seq DESC LIMIT 1");
        if (top.text(std::string(canonicalKind)).text(docId).row()) {
            const Row r = top.all();
            out["undoLabel"] = savesql::textOf(r, "label");
            out["topUndoSeq"] = savesql::integerOf(r, "seq");
            if (const auto mut = savesql::optionalText(r, "mutation_id"); mut && !mut->empty()) {
                out["topUndoMutationId"] = *mut;
            }
        }
        store::requireOk(db, top, "top undo entry lookup");
    }
    if (redoDepth > 0) {
        Statement top(db, "SELECT seq, label, mutation_id FROM document_undo_entries "
                          "WHERE kind = ? AND document_id = ? AND state = 'undone' ORDER BY seq ASC LIMIT 1");
        if (top.text(std::string(canonicalKind)).text(docId).row()) {
            const Row r = top.all();
            out["redoLabel"] = savesql::textOf(r, "label");
            out["topRedoSeq"] = savesql::integerOf(r, "seq");
            if (const auto mut = savesql::optionalText(r, "mutation_id"); mut && !mut->empty()) {
                out["topRedoMutationId"] = *mut;
            }
        }
        store::requireOk(db, top, "top redo entry lookup");
    }
    return out;
}

// ---- Workflow Delta Composition (for 500 ms groupId coalescing) ------------

Ordered composeWorkflowArrayPatch(const Ordered& a, const Ordered& b) {
    std::vector<std::string> removedOrder;
    std::unordered_set<std::string> removedSet;
    std::vector<std::string> upsertedOrder;
    std::unordered_map<std::string, Ordered> upsertedMap;

    const auto addRemoved = [&](const std::string& id) {
        if (upsertedMap.erase(id) > 0) {
            std::erase(upsertedOrder, id);
        }
        if (removedSet.insert(id).second) {
            removedOrder.push_back(id);
        }
    };
    const auto addUpserted = [&](const Ordered& item) {
        if (!item.is_object() || !item.contains("id") || !item["id"].is_string()) return;
        const std::string id = item["id"].get<std::string>();
        if (removedSet.erase(id) > 0) {
            std::erase(removedOrder, id);
        }
        if (upsertedMap.find(id) == upsertedMap.end()) {
            upsertedOrder.push_back(id);
        }
        upsertedMap[id] = item;
    };

    for (const Ordered* patch : {&a, &b}) {
        if (!patch->is_object()) continue;
        if (const auto it = patch->find("removed"); it != patch->end() && it->is_array()) {
            for (const auto& id : *it) {
                if (id.is_string()) addRemoved(id.get<std::string>());
            }
        }
        if (const auto it = patch->find("upserted"); it != patch->end() && it->is_array()) {
            for (const auto& item : *it) addUpserted(item);
        }
    }

    Ordered out = Ordered::object();
    Ordered rem = Ordered::array();
    for (const auto& id : removedOrder) rem.push_back(id);
    Ordered ups = Ordered::array();
    for (const auto& id : upsertedOrder) ups.push_back(upsertedMap.at(id));
    out["removed"] = std::move(rem);
    out["upserted"] = std::move(ups);
    return out;
}

std::string composeWorkflowDeltaJson(std::string_view firstJson, std::string_view secondJson) {
    const Ordered a = Ordered::parse(firstJson, nullptr, false);
    const Ordered b = Ordered::parse(secondJson, nullptr, false);
    if (!a.is_object() || !b.is_object()) return std::string(secondJson);

    Ordered out = Ordered::object();
    out["kind"] = "workflow";
    const auto getObj = [](const Ordered& o, const char* k) -> Ordered {
        const auto it = o.find(k);
        return (it != o.end() && it->is_object()) ? *it : Ordered::object();
    };
    out["nodes"] = composeWorkflowArrayPatch(getObj(a, "nodes"), getObj(b, "nodes"));
    out["edges"] = composeWorkflowArrayPatch(getObj(a, "edges"), getObj(b, "edges"));
    out["links"] = composeWorkflowArrayPatch(getObj(a, "links"), getObj(b, "links"));

    Ordered metaSet = Ordered::object();
    std::vector<std::string> metaUnsetOrder;
    std::unordered_set<std::string> metaUnsetSet;
    for (const Ordered* d : {&a, &b}) {
        const auto mIt = d->find("meta");
        if (mIt == d->end() || !mIt->is_object()) continue;
        if (const auto uIt = mIt->find("unset"); uIt != mIt->end() && uIt->is_array()) {
            for (const auto& k : *uIt) {
                if (!k.is_string()) continue;
                const std::string key = k.get<std::string>();
                metaSet.erase(key);
                if (metaUnsetSet.insert(key).second) metaUnsetOrder.push_back(key);
            }
        }
        if (const auto sIt = mIt->find("set"); sIt != mIt->end() && sIt->is_object()) {
            for (const auto& [k, v] : sIt->items()) {
                if (metaUnsetSet.erase(k) > 0) std::erase(metaUnsetOrder, k);
                metaSet[k] = v;
            }
        }
    }
    Ordered meta = Ordered::object();
    meta["set"] = std::move(metaSet);
    Ordered unsetArr = Ordered::array();
    for (const auto& k : metaUnsetOrder) unsetArr.push_back(k);
    meta["unset"] = std::move(unsetArr);
    out["meta"] = std::move(meta);
    return savejson::stringify(out, 0);
}

// ---- Script & Storyboard Delta Composition (for 500 ms groupId coalescing) -

Ordered composeMetaPatch(const Ordered& a, const Ordered& b) {
    Ordered setObj = Ordered::object();
    std::vector<std::string> unsetOrder;
    std::unordered_set<std::string> unsetSet;
    for (const Ordered* m : {&a, &b}) {
        if (!m->is_object()) continue;
        if (const auto uIt = m->find("unset"); uIt != m->end() && uIt->is_array()) {
            for (const auto& k : *uIt) {
                if (!k.is_string()) continue;
                const std::string key = k.get<std::string>();
                setObj.erase(key);
                if (unsetSet.insert(key).second) unsetOrder.push_back(key);
            }
        }
        if (const auto sIt = m->find("set"); sIt != m->end() && sIt->is_object()) {
            for (const auto& [k, v] : sIt->items()) {
                if (unsetSet.erase(k) > 0) std::erase(unsetOrder, k);
                setObj[k] = v;
            }
        }
    }
    Ordered out = Ordered::object();
    out["set"] = std::move(setObj);
    Ordered unsetArr = Ordered::array();
    for (const auto& k : unsetOrder) unsetArr.push_back(k);
    out["unset"] = std::move(unsetArr);
    return out;
}

Ordered composeFieldRowDelta(const Ordered& a, const Ordered& b, bool isShots) {
    struct FieldEdits {
        Ordered setObj = Ordered::object();
        std::vector<std::string> unsetOrder;
        std::unordered_set<std::string> unsetSet;
    };
    std::vector<std::string> removedOrder;
    std::unordered_set<std::string> removedSet;
    std::vector<std::string> fieldOrder;
    std::unordered_map<std::string, FieldEdits> fieldMap;

    for (const Ordered* d : {&a, &b}) {
        if (!d->is_object()) continue;
        if (const auto rIt = d->find("removed"); rIt != d->end() && rIt->is_array()) {
            for (const auto& idVal : *rIt) {
                if (!idVal.is_string()) continue;
                const std::string id = idVal.get<std::string>();
                if (fieldMap.erase(id) > 0) std::erase(fieldOrder, id);
                if (removedSet.insert(id).second) removedOrder.push_back(id);
            }
        }
        if (const auto fIt = d->find("fields"); fIt != d->end() && fIt->is_array()) {
            for (const auto& entry : *fIt) {
                if (!entry.is_object() || !entry.contains("id") || !entry["id"].is_string()) continue;
                const std::string id = entry["id"].get<std::string>();
                if (removedSet.erase(id) > 0) std::erase(removedOrder, id);
                if (fieldMap.find(id) == fieldMap.end()) fieldOrder.push_back(id);
                FieldEdits& edits = fieldMap[id];
                if (const auto uIt = entry.find("unset"); uIt != entry.end() && uIt->is_array()) {
                    for (const auto& k : *uIt) {
                        if (!k.is_string()) continue;
                        const std::string key = k.get<std::string>();
                        edits.setObj.erase(key);
                        if (edits.unsetSet.insert(key).second) edits.unsetOrder.push_back(key);
                    }
                }
                if (const auto sIt = entry.find("set"); sIt != entry.end() && sIt->is_object()) {
                    for (const auto& [k, v] : sIt->items()) {
                        if (edits.unsetSet.erase(k) > 0) std::erase(edits.unsetOrder, k);
                        edits.setObj[k] = v;
                    }
                }
            }
        }
    }

    Ordered out = Ordered::object();
    if (!removedOrder.empty()) {
        Ordered rem = Ordered::array();
        for (const auto& id : removedOrder) rem.push_back(id);
        out["removed"] = std::move(rem);
    }
    if (!fieldOrder.empty()) {
        Ordered fields = Ordered::array();
        for (const auto& id : fieldOrder) {
            auto& edits = fieldMap.at(id);
            Ordered entry = Ordered::object();
            entry["id"] = id;
            entry["set"] = std::move(edits.setObj);
            Ordered unsetArr = Ordered::array();
            for (const auto& k : edits.unsetOrder) unsetArr.push_back(k);
            entry["unset"] = std::move(unsetArr);
            fields.push_back(std::move(entry));
        }
        out["fields"] = std::move(fields);
    }
    if (isShots) {
        if (b.is_object() && b.contains("orderIds")) out["orderIds"] = b["orderIds"];
        else if (a.is_object() && a.contains("orderIds")) out["orderIds"] = a["orderIds"];
        if (b.is_object() && b.contains("order")) out["order"] = b["order"];
        else if (a.is_object() && a.contains("order")) out["order"] = a["order"];
    } else {
        if (b.is_object() && b.contains("order")) out["order"] = b["order"];
        else if (a.is_object() && a.contains("order")) out["order"] = a["order"];
    }
    if (b.is_object() && b.contains("present")) out["present"] = b["present"];
    else if (a.is_object() && a.contains("present")) out["present"] = a["present"];
    return out;
}

std::string composeScriptDeltaJson(std::string_view firstJson, std::string_view secondJson) {
    const Ordered a = Ordered::parse(firstJson, nullptr, false);
    const Ordered b = Ordered::parse(secondJson, nullptr, false);
    if (!a.is_object() || a.empty()) return std::string(secondJson);
    if (!b.is_object() || b.empty()) return std::string(firstJson);

    const auto getObj = [](const Ordered& o, const char* k) -> Ordered {
        const auto it = o.find(k);
        return (it != o.end() && it->is_object()) ? *it : Ordered::object();
    };
    Ordered out = Ordered::object();
    out["kind"] = "script";

    Ordered sections = composeFieldRowDelta(getObj(a, "sections"), getObj(b, "sections"), false);
    if (!sections.empty()) out["sections"] = std::move(sections);
    Ordered lines = composeFieldRowDelta(getObj(a, "lines"), getObj(b, "lines"), false);
    if (!lines.empty()) out["lines"] = std::move(lines);
    Ordered cast = composeFieldRowDelta(getObj(a, "cast"), getObj(b, "cast"), false);
    if (!cast.empty()) out["cast"] = std::move(cast);

    std::vector<std::string> lineOrderKeys;
    std::unordered_map<std::string, Ordered> lineOrderMap;
    for (const Ordered* d : {&a, &b}) {
        const auto loIt = d->find("lineOrder");
        if (loIt == d->end() || !loIt->is_array()) continue;
        for (const auto& entry : *loIt) {
            if (!entry.is_object() || !entry.contains("sectionId") || !entry["sectionId"].is_string()) continue;
            const std::string sid = entry["sectionId"].get<std::string>();
            if (lineOrderMap.find(sid) == lineOrderMap.end()) lineOrderKeys.push_back(sid);
            lineOrderMap[sid] = entry;
        }
    }
    if (!lineOrderKeys.empty()) {
        Ordered lineOrder = Ordered::array();
        for (const auto& sid : lineOrderKeys) lineOrder.push_back(lineOrderMap.at(sid));
        out["lineOrder"] = std::move(lineOrder);
    }

    if (a.contains("meta") || b.contains("meta")) {
        Ordered meta = composeMetaPatch(getObj(a, "meta"), getObj(b, "meta"));
        if (!meta["set"].empty() || !meta["unset"].empty()) out["meta"] = std::move(meta);
    }
    return savejson::stringify(out, 0);
}

std::string composeStoryboardDeltaJson(std::string_view firstJson, std::string_view secondJson) {
    const Ordered a = Ordered::parse(firstJson, nullptr, false);
    const Ordered b = Ordered::parse(secondJson, nullptr, false);
    if (!a.is_object() || a.empty()) return std::string(secondJson);
    if (!b.is_object() || b.empty()) return std::string(firstJson);

    const auto getObj = [](const Ordered& o, const char* k) -> Ordered {
        const auto it = o.find(k);
        return (it != o.end() && it->is_object()) ? *it : Ordered::object();
    };
    Ordered out = Ordered::object();
    out["kind"] = "storyboard";

    Ordered shots = composeFieldRowDelta(getObj(a, "shots"), getObj(b, "shots"), true);
    if (!shots.empty()) out["shots"] = std::move(shots);
    Ordered scenes = composeFieldRowDelta(getObj(a, "scenes"), getObj(b, "scenes"), false);
    if (!scenes.empty()) out["scenes"] = std::move(scenes);
    Ordered beats = composeFieldRowDelta(getObj(a, "beats"), getObj(b, "beats"), false);
    if (!beats.empty()) out["beats"] = std::move(beats);
    Ordered sceneClips = composeFieldRowDelta(getObj(a, "sceneClips"), getObj(b, "sceneClips"), false);
    if (!sceneClips.empty()) out["sceneClips"] = std::move(sceneClips);

    if (a.contains("screenplay") || b.contains("screenplay")) {
        const Ordered aSp = getObj(a, "screenplay");
        const Ordered bSp = getObj(b, "screenplay");
        if (bSp.contains("present") && bSp["present"].is_boolean() && !bSp["present"].get<bool>()) {
            Ordered sp = Ordered::object();
            sp["set"] = Ordered::object();
            sp["unset"] = Ordered::array();
            sp["present"] = false;
            out["screenplay"] = std::move(sp);
        } else {
            Ordered sp = composeMetaPatch(aSp, bSp);
            if (bSp.contains("present")) sp["present"] = bSp["present"];
            else if (aSp.contains("present")) sp["present"] = aSp["present"];
            if (!sp["set"].empty() || !sp["unset"].empty() || sp.contains("present")) {
                out["screenplay"] = std::move(sp);
            }
        }
    }

    if (a.contains("meta") || b.contains("meta")) {
        Ordered meta = composeMetaPatch(getObj(a, "meta"), getObj(b, "meta"));
        if (!meta["set"].empty() || !meta["unset"].empty()) out["meta"] = std::move(meta);
    }
    return savejson::stringify(out, 0);
}

// ---- Patch Engine Adapters (RFC 6902 JSON Patch + Unified Text Diff) -------

Ordered applyJsonPatchPayload(const Ordered& doc, std::string_view patchText) {
    const auto res = patch_engine::applyStoredJsonPatchPayload(doc, patchText);
    if (!res.ok) {
        Json data = {{"code", res.errorCode}};
        if (res.failedIndex) data["failedIndex"] = *res.failedIndex;
        const ErrorCode code = res.errorCode == "test_failed" ? ErrorCode::Conflict : ErrorCode::Validation;
        throw store::refuse(code, res.errorMessage.empty() ? ("JSON patch failed: " + res.errorCode) : res.errorMessage,
                            std::move(data));
    }
    return res.document;
}

std::string applyTextPatchPayload(std::string_view currentText, std::string_view payload) {
    // Backward compatibility with legacy {"content": "..."} replacement envelope.
    const std::size_t firstNonWs = payload.find_first_not_of(" \t\r\n");
    if (firstNonWs != std::string_view::npos && payload[firstNonWs] == '{') {
        const Json parsed = Json::parse(payload, nullptr, false);
        if (parsed.is_object() && !parsed.contains("format") && parsed.contains("content") && parsed["content"].is_string()) {
            return parsed["content"].get<std::string>();
        }
    }
    const auto res = patch_engine::applyStoredTextPatchPayload(currentText, payload);
    if (!res.ok) {
        const ErrorCode code = (res.errorCode == "diff_context_mismatch" || res.errorCode == "diff_delete_mismatch" ||
                                res.errorCode == "diff_hunk_out_of_range")
                                   ? ErrorCode::Conflict
                                   : ErrorCode::Validation;
        throw store::refuse(code, res.errorMessage.empty() ? ("Text patch failed: " + res.errorCode) : res.errorMessage,
                            {{"code", res.errorCode}});
    }
    return res.text;
}

// ---- Undo Blob Store (.nodetool/undo-blobs/<sha256>) & Reference-Counted GC

fs::path undoBlobDir(const fs::path& baseDir) { return baseDir / ".nodetool" / "undo-blobs"; }

std::string storeUndoBlob(const fs::path& baseDir, std::string_view bytes) {
    const std::string hash = wire::sha256Hex(bytes);
    const fs::path dir = undoBlobDir(baseDir);
    std::error_code ec;
    fs::create_directories(dir, ec);
    if (ec) {
        throw store::refuse(ErrorCode::Internal, "cannot create undo-blobs directory: " + ec.message());
    }
    const fs::path finalPath = dir / hash;
    if (!fs::exists(finalPath, ec)) {
        const fs::path tmpPath = dir / (hash + "." + transport::randomHex32() + ".tmp");
        {
            std::ofstream out(tmpPath, std::ios::binary | std::ios::trunc);
            if (!out) throw store::refuse(ErrorCode::Internal, "cannot write undo blob temp file");
            if (!bytes.empty()) out.write(bytes.data(), static_cast<std::streamsize>(bytes.size()));
            out.flush();
            if (!out.good()) {
                fs::remove(tmpPath, ec);
                throw store::refuse(ErrorCode::Internal, "failed flushing undo blob temp file");
            }
        }
        fs::rename(tmpPath, finalPath, ec);
        if (ec && !fs::exists(finalPath)) {
            fs::remove(tmpPath, ec);
            throw store::refuse(ErrorCode::Internal, "failed committing undo blob: " + ec.message());
        }
        fs::remove(tmpPath, ec);
    }
    return hash;
}

std::optional<std::string> loadUndoBlob(const fs::path& baseDir, std::string_view hash) {
    if (!isLowerHex64(hash)) return std::nullopt;
    const fs::path path = undoBlobDir(baseDir) / std::string(hash);
    std::ifstream in(path, std::ios::binary);
    if (!in) return std::nullopt;
    std::ostringstream ss;
    ss << in.rdbuf();
    return ss.str();
}

// Extracts sha256 ref from a snapshot_ref payload (either bare 64-hex or JSON {"sha256": "<64-hex>"}).
std::optional<std::string> extractSnapshotBlobHash(std::string_view payload) {
    if (isLowerHex64(payload)) return std::string(payload);
    const Json parsed = Json::parse(payload, nullptr, false);
    if (parsed.is_object()) {
        for (const char* key : {"sha256", "blobHash", "hash"}) {
            const std::string v = store::stringOf(parsed, key);
            if (isLowerHex64(v)) return v;
        }
    }
    return std::nullopt;
}

void collectNtLayerHashes(std::string_view text, std::unordered_set<std::string>& out) {
    constexpr std::string_view kPrefix = "ntlayer:";
    std::size_t pos = 0;
    while (pos < text.size()) {
        const std::size_t found = text.find(kPrefix, pos);
        if (found == std::string_view::npos) break;
        const std::size_t hashStart = found + kPrefix.size();
        if (hashStart + 64U <= text.size()) {
            const std::string_view candidate = text.substr(hashStart, 64U);
            if (isLowerHex64(candidate)) {
                out.emplace(candidate);
                pos = hashStart + 64U;
                continue;
            }
        }
        pos = hashStart;
    }
}

bool tableExistsLocal(sqlite3* db, const char* table) {
    Statement q(db, "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?");
    return q.text(table).row();
}

std::unordered_set<std::string> collectLiveUndoBlobHashes(sqlite3* db) {
    std::unordered_set<std::string> live;
    if (tableExistsLocal(db, "document_undo_entries")) {
        Statement q(db, "SELECT payload_format, forward_payload, inverse_payload FROM document_undo_entries");
        while (q.row()) {
            const Row r = q.all();
            const std::string fmt = savesql::textOf(r, "payload_format");
            const std::string fwd = savesql::textOf(r, "forward_payload");
            const std::string inv = savesql::textOf(r, "inverse_payload");
            collectNtLayerHashes(fwd, live);
            collectNtLayerHashes(inv, live);
            if (fmt == "snapshot_ref") {
                if (auto h = extractSnapshotBlobHash(fwd)) live.insert(std::move(*h));
                if (auto h = extractSnapshotBlobHash(inv)) live.insert(std::move(*h));
            }
        }
    }
    for (const char* table : {"image_documents", "image_document_versions"}) {
        if (!tableExistsLocal(db, table)) continue;
        Statement q(db, std::string("SELECT document FROM ") + table + " WHERE document IS NOT NULL");
        while (q.row()) {
            collectNtLayerHashes(savesql::textOf(q.all(), "document"), live);
        }
    }
    return live;
}

bool dirHasCandidateUndoBlobs(const fs::path& dir) noexcept {
    std::error_code ec;
    if (!fs::is_directory(fs::symlink_status(dir, ec))) return false;
    for (auto it = fs::directory_iterator(dir, ec); !ec && it != fs::directory_iterator(); it.increment(ec)) {
        const auto st = fs::symlink_status(it->path(), ec);
        if (ec || !fs::is_regular_file(st)) continue;
        if (isLowerHex64(wire::pathUtf8(it->path().filename()))) return true;
    }
    return false;
}

// ---- Staged File Publication via filebatch::PreparedBatch ------------------

// RAII guard cleaning up temporary staged .part file if not consumed.
// Thread affinity: single write worker thread only.
struct TempStagedFile {
    fs::path path;
    ~TempStagedFile() {
        if (!path.empty()) {
            std::error_code ec;
            fs::remove(path, ec);
        }
    }
    TempStagedFile() = default;
    TempStagedFile(const TempStagedFile&) = delete;
    TempStagedFile& operator=(const TempStagedFile&) = delete;
    TempStagedFile(TempStagedFile&& other) noexcept : path(std::exchange(other.path, {})) {}
    TempStagedFile& operator=(TempStagedFile&& other) noexcept {
        if (this != &other) {
            if (!path.empty()) {
                std::error_code ec;
                fs::remove(path, ec);
            }
            path = std::exchange(other.path, {});
        }
        return *this;
    }
};

TempStagedFile stageBytesInFolder(const fs::path& projectFolder, std::string_view bytes) {
    const fs::path stageDir = projectFolder / ".nodetool" / "staging";
    std::error_code ec;
    fs::create_directories(stageDir, ec);
    if (ec) {
        throw store::refuse(ErrorCode::Internal, "cannot create staging directory: " + ec.message());
    }
    TempStagedFile temp;
    temp.path = stageDir / (transport::randomHex32() + ".part");
    std::ofstream out(temp.path, std::ios::binary | std::ios::trunc);
    if (!out) {
        throw store::refuse(ErrorCode::Internal, "cannot open staged file for writing");
    }
    if (!bytes.empty()) {
        out.write(bytes.data(), static_cast<std::streamsize>(bytes.size()));
    }
    out.flush();
    if (!out.good()) {
        throw store::refuse(ErrorCode::Internal, "failed writing staged file bytes");
    }
    return temp;
}

// Serializes canonical project-folder JSON file for column-backed JSON kinds
// matching `packages/project-services/src/*-file.ts` (`documentFileText`).
std::string serializeProjectJsonFile(std::string_view canonicalKind, const Row& row) {
    Ordered file = Ordered::object();
    const std::string id = savesql::textOf(row, "id");
    if (canonicalKind == "workflow") {
        file["format"] = "nodetool.workflow";
        file["version"] = 1;
        file["id"] = id;
        file["description"] = savesql::optionalText(row, "description").value_or(std::string());
        const std::string tagsRaw = savesql::textOf(row, "tags");
        Ordered tags = tagsRaw.empty() ? Ordered::array() : Ordered::parse(tagsRaw, nullptr, false);
        file["tags"] = tags.is_array() ? std::move(tags) : Ordered::array();
        if (const auto rm = savesql::optionalText(row, "run_mode")) file["run_mode"] = *rm;
        else file["run_mode"] = nullptr;
        const std::string setRaw = savesql::textOf(row, "settings");
        Ordered settings = setRaw.empty() ? Ordered::object() : Ordered::parse(setRaw, nullptr, false);
        file["settings"] = settings.is_object() ? std::move(settings) : Ordered::object();
        const std::string graphRaw = savesql::textOf(row, "graph");
        Ordered graph = graphRaw.empty() ? Ordered::object() : Ordered::parse(graphRaw, nullptr, false);
        file["graph"] = graph.is_object() ? std::move(graph) : Ordered::object();
    } else if (canonicalKind == "timeline") {
        file["format"] = "nodetool.timeline";
        file["version"] = 1;
        file["id"] = id;
        file["fps"] = savesql::integerOf(row, "fps");
        file["width"] = savesql::integerOf(row, "width");
        file["height"] = savesql::integerOf(row, "height");
        file["duration_ms"] = savesql::integerOf(row, "duration_ms");
        Ordered doc = Ordered::parse(savesql::textOf(row, "document"), nullptr, false);
        file["document"] = doc.is_object() ? std::move(doc) : Ordered::object();
    } else if (canonicalKind == "script") {
        file["format"] = "nodetool.script";
        file["version"] = 1;
        file["id"] = id;
        Ordered doc = Ordered::parse(savesql::textOf(row, "document"), nullptr, false);
        file["document"] = doc.is_object() ? std::move(doc) : Ordered::object();
    } else if (canonicalKind == "storyboard") {
        file["format"] = "nodetool.storyboard";
        file["version"] = 1;
        file["id"] = id;
        Ordered doc = Ordered::parse(savesql::textOf(row, "document"), nullptr, false);
        file["document"] = doc.is_object() ? std::move(doc) : Ordered::object();
    } else if (canonicalKind == "application") {
        file["format"] = "nodetool.app";
        file["version"] = 1;
        file["id"] = id;
        file["description"] = savesql::optionalText(row, "description").value_or(std::string());
        Ordered doc = Ordered::parse(savesql::textOf(row, "document"), nullptr, false);
        file["document"] = doc.is_object() ? std::move(doc) : Ordered::object();
    } else if (canonicalKind == "jsscript") {
        file["format"] = "nodetool.jsscript";
        file["version"] = 1;
        file["id"] = id;
        Ordered doc = Ordered::parse(savesql::textOf(row, "document"), nullptr, false);
        file["document"] = doc.is_object() ? std::move(doc) : Ordered::object();
    }
    return savejson::stringify(file, 2) + "\n";
}

// ---- Asset Ref-Set Sync (replaceRefs) --------------------------------------

void syncDocumentAssetRefs(sqlite3* db, std::string_view canonicalKind, const std::string& docId,
                           std::string_view serializedDoc, const std::string& nowIso) {
    const std::string_view refType = refDocTypeFor(canonicalKind);
    if (refType.empty()) return;

    const bool isStoryboard = canonicalKind == "storyboard";
    auto refs = assetmanage::documentAssetReferences(serializedDoc, isStoryboard);
    std::vector<std::string> uniqueRefs;
    std::set<std::string> seen;
    for (auto& ref : refs) {
        if (!ref.empty() && ref.size() <= 256 && seen.insert(ref).second) {
            uniqueRefs.push_back(std::move(ref));
        }
    }

    const std::string versionId = "current:" + transport::randomHex32();
    const std::string contentHash = wire::sha256Hex(serializedDoc);
    {
        Statement delSets(db, "DELETE FROM nodetool_document_ref_sets "
                              "WHERE document_type = ? AND document_id = ? AND (version_id = '' OR version_id LIKE 'current:%')");
        if (!delSets.text(std::string(refType)).text(docId).done()) {
            throw store::refuse(ErrorCode::Internal, std::string("failed clearing ref sets: ") + sqlite3_errmsg(db));
        }
    }
    {
        Statement delRefs(db, "DELETE FROM nodetool_document_refs "
                              "WHERE document_type = ? AND document_id = ? AND (version_id = '' OR version_id LIKE 'current:%')");
        if (!delRefs.text(std::string(refType)).text(docId).done()) {
            throw store::refuse(ErrorCode::Internal, std::string("failed clearing refs: ") + sqlite3_errmsg(db));
        }
    }
    for (const std::string& assetId : uniqueRefs) {
        for (const char* role : {"viewer", "editor"}) {
            Statement ins(db, "INSERT OR IGNORE INTO nodetool_document_refs "
                              "(id, document_type, document_id, scope, version_id, file) VALUES (?, ?, ?, ?, ?, ?)");
            if (!ins.text(transport::randomHex32())
                     .text(std::string(refType))
                     .text(docId)
                     .text(role)
                     .text(versionId)
                     .text(assetId)
                     .done()) {
                throw store::refuse(ErrorCode::Internal, std::string("failed inserting document ref: ") + sqlite3_errmsg(db));
            }
        }
    }
    Statement insSet(db, "INSERT INTO nodetool_document_ref_sets "
                         "(id, document_type, document_id, version_id, content_hash, written_at) VALUES (?, ?, ?, ?, ?, ?)");
    if (!insSet.text(transport::randomHex32())
             .text(std::string(refType))
             .text(docId)
             .text(versionId)
             .text(contentHash)
             .text(nowIso)
             .done()) {
        throw store::refuse(ErrorCode::Internal, std::string("failed inserting document ref set: ") + sqlite3_errmsg(db));
    }
}

// ---- Revision Deltas, Undo Entries & Mutation Replay Helpers ---------------

void appendRevisionDelta(sqlite3* db, std::string_view canonicalKind, const std::string& docId,
                         const std::string& userId, std::int64_t baseRev, std::int64_t newRev,
                         std::string_view transitionType, const std::string& mutationId,
                         const std::string& actorInstance, const std::optional<std::string>& deltaJson,
                         bool deltaOmitted, std::size_t deltaBytes, const std::string& createdAt) {
    Statement ins(db, "INSERT OR REPLACE INTO document_revision_deltas "
                      "(kind, document_id, user_id, revision, base_revision, transition_type, mutation_id, "
                      "actor_instance, delta_json, delta_omitted, delta_bytes, created_at) "
                      "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
    ins.text(std::string(canonicalKind))
        .text(docId)
        .text(userId)
        .integer(newRev)
        .integer(baseRev)
        .text(std::string(transitionType));
    if (mutationId.empty()) ins.cell(nullptr);
    else ins.text(mutationId);
    ins.text(actorInstance);
    if (deltaOmitted || !deltaJson) ins.cell(nullptr);
    else ins.text(*deltaJson);
    ins.integer(deltaOmitted ? 1 : 0)
        .integer(static_cast<std::int64_t>(deltaBytes))
        .text(createdAt);
    if (!ins.done()) {
        throw store::refuse(ErrorCode::Internal, std::string("failed appending revision delta: ") + sqlite3_errmsg(db));
    }

    Statement prune(db, "DELETE FROM document_revision_deltas WHERE kind = ? AND document_id = ? AND revision NOT IN ("
                        "SELECT revision FROM document_revision_deltas WHERE kind = ? AND document_id = ? ORDER BY revision DESC LIMIT ?)");
    if (!prune.text(std::string(canonicalKind))
             .text(docId)
             .text(std::string(canonicalKind))
             .text(docId)
             .integer(kRevisionDeltasKept)
             .done()) {
        throw store::refuse(ErrorCode::Internal, std::string("failed pruning revision deltas: ") + sqlite3_errmsg(db));
    }
}

bool pruneUndoEntries(sqlite3* db, std::string_view canonicalKind, const std::string& docId) {
    const std::int64_t limit = undoLimitFor(canonicalKind);
    struct UndoMeta {
        std::string id;
        std::int64_t bytes = 0;
    };
    std::vector<UndoMeta> applied;
    std::int64_t totalBytes = 0;
    {
        Statement q(db, "SELECT id, payload_bytes FROM document_undo_entries "
                        "WHERE kind = ? AND document_id = ? AND state = 'applied' ORDER BY seq ASC");
        q.text(std::string(canonicalKind)).text(docId);
        while (q.row()) {
            const Row r = q.all();
            const std::int64_t b = savesql::integerOf(r, "payload_bytes");
            applied.push_back({savesql::textOf(r, "id"), b});
            totalBytes += b;
        }
        store::requireOk(db, q, "undo retention scan");
    }

    std::size_t dropCount = 0;
    while (applied.size() - dropCount > 1 &&
           (static_cast<std::int64_t>(applied.size() - dropCount) > limit || totalBytes > kMaxUndoBytes)) {
        totalBytes -= applied[dropCount].bytes;
        ++dropCount;
    }
    for (std::size_t i = 0; i < dropCount; ++i) {
        Statement del(db, "DELETE FROM document_undo_entries WHERE id = ?");
        if (!del.text(applied[i].id).done()) {
            throw store::refuse(ErrorCode::Internal, std::string("failed pruning undo entry: ") + sqlite3_errmsg(db));
        }
    }
    return dropCount > 0;
}

Ordered buildExtraReplaceOp(ExtraDocumentKind kind, const Ordered& afterDoc) {
    Ordered op = Ordered::object();
    switch (kind) {
        case ExtraDocumentKind::ImageDocument:
            op["op"] = "replaceSketch";
            op["document"] = afterDoc;
            break;
        case ExtraDocumentKind::Application:
            op["op"] = "replaceApplication";
            op["document"] = afterDoc;
            break;
        case ExtraDocumentKind::JsScript:
            op["op"] = "replaceJsScript";
            op["document"] = afterDoc;
            break;
        case ExtraDocumentKind::Game:
            op["op"] = "set_document";
            op["document"] = afterDoc;
            break;
        case ExtraDocumentKind::Model3d:
            op["op"] = "replace_scene";
            op["scene"] = afterDoc;
            break;
        case ExtraDocumentKind::TextDocument:
            op["op"] = "replaceText";
            if (afterDoc.contains("content") && afterDoc["content"].is_string()) {
                op["text"] = afterDoc["content"];
            } else if (afterDoc.contains("text") && afterDoc["text"].is_string()) {
                op["text"] = afterDoc["text"];
            } else {
                op["text"] = "";
            }
            break;
    }
    return op;
}

std::string emptyExtraDeltaJson(ExtraDocumentKind kind) {
    Ordered d = Ordered::object();
    d["kind"] = std::string(nodetool::document_cores::extras::extraDocumentKindName(kind));
    return savejson::stringify(d, 0);
}

bool pushUndoEntry(sqlite3* db, std::string_view canonicalKind, const std::string& docId,
                   const std::string& ownerUserId, const std::string& actorUserId,
                   const std::string& actorInstance, const std::string& mutationId,
                   std::int64_t baseRev, std::int64_t resultRev, const std::string& label,
                   const std::string& groupId, std::string_view payloadFormat,
                   const std::string& forwardPayload, const std::string& inversePayload,
                   const std::string& nowIso,
                   const Ordered* beforeDoc = nullptr,
                   const Ordered* afterDoc = nullptr,
                   const std::string* beforeText = nullptr,
                   const std::string* afterText = nullptr) {
    bool prunedRows = false;
    // 1. Clear redo branch.
    {
        Statement clearRedo(db, "DELETE FROM document_undo_entries WHERE kind = ? AND document_id = ? AND state = 'undone'");
        if (!clearRedo.text(std::string(canonicalKind)).text(docId).done()) {
            throw store::refuse(ErrorCode::Internal, std::string("failed clearing redo branch: ") + sqlite3_errmsg(db));
        }
        if (sqlite3_changes(db) > 0) prunedRows = true;
    }

    // 2. Check 500 ms coalescing for matching (actor_user_id, actor_instance, group_id).
    bool coalesced = false;
    if (!groupId.empty()) {
        Statement topQ(db, "SELECT id, seq, actor_user_id, actor_instance, group_id, payload_format, "
                           "forward_payload, inverse_payload, created_at FROM document_undo_entries "
                           "WHERE kind = ? AND document_id = ? AND state = 'applied' ORDER BY seq DESC LIMIT 1");
        if (topQ.text(std::string(canonicalKind)).text(docId).row()) {
            const Row prev = topQ.all();
            const std::string prevActorUser = savesql::textOf(prev, "actor_user_id");
            const std::string prevActorInst = savesql::textOf(prev, "actor_instance");
            const std::string prevGroup = savesql::textOf(prev, "group_id");
            const std::string prevFormat = savesql::textOf(prev, "payload_format");
            const auto prevMs = store::parseIsoMs(savesql::textOf(prev, "created_at"));
            const auto nowMs = store::parseIsoMs(nowIso);
            if (prevActorUser == actorUserId && prevActorInst == actorInstance && prevGroup == groupId &&
                prevFormat == payloadFormat && prevMs && nowMs && (*nowMs - *prevMs) >= 0 &&
                (*nowMs - *prevMs) <= kCoalesceWindowMs) {
                std::string composedForward = forwardPayload;
                std::string composedInverse = savesql::textOf(prev, "inverse_payload");
                if (payloadFormat == "delta" && canonicalKind == "workflow") {
                    composedForward = composeWorkflowDeltaJson(savesql::textOf(prev, "forward_payload"), forwardPayload);
                    composedInverse = composeWorkflowDeltaJson(inversePayload, savesql::textOf(prev, "inverse_payload"));
                } else if (payloadFormat == "delta" && canonicalKind == "script") {
                    composedForward = composeScriptDeltaJson(savesql::textOf(prev, "forward_payload"), forwardPayload);
                    composedInverse = composeScriptDeltaJson(inversePayload, savesql::textOf(prev, "inverse_payload"));
                } else if (payloadFormat == "delta" && canonicalKind == "storyboard") {
                    composedForward = composeStoryboardDeltaJson(savesql::textOf(prev, "forward_payload"), forwardPayload);
                    composedInverse = composeStoryboardDeltaJson(inversePayload, savesql::textOf(prev, "inverse_payload"));
                } else if (payloadFormat == "delta" && canonicalKind == "timeline" &&
                           beforeDoc != nullptr && afterDoc != nullptr) {
                    timeline_core prevCore;
                    if (prevCore.init(savejson::stringify(*beforeDoc, 0)).ok) {
                        const auto undone = prevCore.applyDelta(savesql::textOf(prev, "inverse_payload"));
                        if (undone.ok) {
                            composedForward = savejson::stringify(
                                timeline_core::computeDelta(undone.document, *afterDoc, false), 0);
                            composedInverse = savejson::stringify(
                                timeline_core::computeDelta(*afterDoc, undone.document, false), 0);
                        }
                    }
                } else if (payloadFormat == "delta" && beforeDoc != nullptr && afterDoc != nullptr) {
                    if (const auto extraKind = nodetool::document_cores::extras::parseExtraDocumentKind(canonicalKind)) {
                        ExtraDocumentCore prevCore(*extraKind);
                        if (prevCore.init(savejson::stringify(*beforeDoc, 0)).ok) {
                            const auto undone = prevCore.applyDelta(savesql::textOf(prev, "inverse_payload"));
                            if (undone.ok) {
                                const Ordered replaceOp = buildExtraReplaceOp(*extraKind, *afterDoc);
                                const auto net = prevCore.applyOp(savejson::stringify(replaceOp, 0), "", 0);
                                if (net.ok) {
                                    if (net.changed) {
                                        composedForward = savejson::stringify(net.delta, 0);
                                        composedInverse = savejson::stringify(net.inverseDelta, 0);
                                    } else {
                                        composedForward = emptyExtraDeltaJson(*extraKind);
                                        composedInverse = composedForward;
                                    }
                                }
                            }
                        }
                    }
                } else if (payloadFormat == "patch") {
                    if (canonicalKind == "text-document" && beforeText != nullptr && afterText != nullptr) {
                        try {
                            const std::string origText = applyTextPatchPayload(*beforeText, savesql::textOf(prev, "inverse_payload"));
                            composedForward = patch_engine::computeUnifiedDiff(origText, *afterText);
                            composedInverse = patch_engine::computeUnifiedDiff(*afterText, origText);
                        } catch (...) { // NOLINT(bugprone-empty-catch): fall back to uncomposed replacement
                        }
                    } else {
                        const Ordered prevF = Ordered::parse(savesql::textOf(prev, "forward_payload"), nullptr, false);
                        const Ordered nextF = Ordered::parse(forwardPayload, nullptr, false);
                        const Ordered prevI = Ordered::parse(savesql::textOf(prev, "inverse_payload"), nullptr, false);
                        const Ordered nextI = Ordered::parse(inversePayload, nullptr, false);
                        if (prevF.is_array() && nextF.is_array() && prevI.is_array() && nextI.is_array()) {
                            Ordered cf = prevF;
                            for (const auto& op : nextF) cf.push_back(op);
                            Ordered ci = nextI;
                            for (const auto& op : prevI) ci.push_back(op);
                            composedForward = savejson::stringify(cf, 0);
                            composedInverse = savejson::stringify(ci, 0);
                        }
                    }
                } else if (payloadFormat == "snapshot_ref") {
                    // Intermediate snapshot blob replaced by newer forward snapshot may now be unreferenced.
                    prunedRows = true;
                }
                const std::int64_t payloadBytes = static_cast<std::int64_t>(composedForward.size() + composedInverse.size());
                Statement upd(db, "UPDATE document_undo_entries SET result_revision = ?, mutation_id = ?, "
                                  "forward_payload = ?, inverse_payload = ?, payload_bytes = ?, created_at = ?, "
                                  "label = CASE WHEN ? != '' THEN ? ELSE label END WHERE id = ?");
                const std::string clampedLabel = label.size() > 128 ? label.substr(0, 128) : label;
                if (!upd.integer(resultRev)
                         .text(mutationId)
                         .text(composedForward)
                         .text(composedInverse)
                         .integer(payloadBytes)
                         .text(nowIso)
                         .text(clampedLabel)
                         .text(clampedLabel)
                         .text(savesql::textOf(prev, "id"))
                         .done()) {
                    throw store::refuse(ErrorCode::Internal, std::string("failed coalescing undo entry: ") + sqlite3_errmsg(db));
                }
                coalesced = true;
            }
        }
        store::requireOk(db, topQ, "undo coalesce lookup");
    }

    if (!coalesced) {
        std::int64_t nextSeq = 1;
        {
            Statement maxQ(db, "SELECT COALESCE(MAX(seq), 0) + 1 AS next_seq FROM document_undo_entries "
                               "WHERE kind = ? AND document_id = ?");
            if (maxQ.text(std::string(canonicalKind)).text(docId).row()) {
                nextSeq = savesql::integerOf(maxQ.all(), "next_seq");
            }
            store::requireOk(db, maxQ, "undo seq lookup");
        }
        const std::string clampedLabel = label.size() > 128 ? label.substr(0, 128) : label;
        const std::int64_t payloadBytes = static_cast<std::int64_t>(forwardPayload.size() + inversePayload.size());
        Statement ins(db, "INSERT INTO document_undo_entries "
                          "(id, kind, document_id, user_id, actor_user_id, seq, state, group_id, mutation_id, "
                          "base_revision, result_revision, label, actor_instance, payload_format, "
                          "forward_payload, inverse_payload, payload_bytes, created_at) "
                          "VALUES (?, ?, ?, ?, ?, ?, 'applied', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
        ins.text(transport::randomHex32())
            .text(std::string(canonicalKind))
            .text(docId)
            .text(ownerUserId)
            .text(actorUserId)
            .integer(nextSeq);
        if (groupId.empty()) ins.cell(nullptr);
        else ins.text(groupId);
        ins.text(mutationId)
            .integer(baseRev)
            .integer(resultRev)
            .text(clampedLabel)
            .text(actorInstance)
            .text(std::string(payloadFormat))
            .text(forwardPayload)
            .text(inversePayload)
            .integer(payloadBytes)
            .text(nowIso);
        if (!ins.done()) {
            throw store::refuse(ErrorCode::Internal, std::string("failed inserting undo entry: ") + sqlite3_errmsg(db));
        }
    }

    if (pruneUndoEntries(db, canonicalKind, docId)) prunedRows = true;
    return prunedRows;
}

std::optional<RowWriteOutcome> checkIdempotentMutation(sqlite3* db, std::string_view canonicalKind,
                                                       const std::string& docId, const std::string& mutationId,
                                                       const std::string& requestHash) {
    Statement q(db, "SELECT request_hash, outcome_json FROM document_mutations "
                    "WHERE kind = ? AND document_id = ? AND mutation_id = ? LIMIT 1");
    if (!q.text(std::string(canonicalKind)).text(docId).text(mutationId).row()) {
        store::requireOk(db, q, "mutation replay lookup");
        return std::nullopt;
    }
    const Row row = q.all();
    const std::string storedHash = savesql::textOf(row, "request_hash");
    if (storedHash != requestHash) {
        throw store::refuse(ErrorCode::Conflict,
                            "Mutation id \"" + mutationId + "\" was already committed with different arguments",
                            {{"code", "mutation_id_reused"},
                             {"conflictCode", "mutation_id_reused"},
                             {"mutationId", mutationId}});
    }
    const std::string outcomeText = savesql::textOf(row, "outcome_json");
    Json parsed = Json::parse(outcomeText, nullptr, false);
    if (!parsed.is_object()) {
        throw store::refuse(ErrorCode::Corrupt, "stored outcome_json for mutation " + mutationId + " is invalid");
    }
    parsed["replayed"] = true;
    RowWriteOutcome out;
    out.replayed = true;
    out.result = "{}";
    out.payload = parsed.dump();
    return out;
}

void recordLiveMutation(sqlite3* db, std::string_view canonicalKind, const std::string& docId,
                        const std::string& mutationId, std::int64_t resultRevision,
                        const std::string& updatedAt, std::int64_t schemaVersion,
                        const std::string& requestHash, const Json& replayOutcome,
                        const std::string& createdAt) {
    Statement ins(db, "INSERT INTO document_mutations "
                      "(id, kind, document_id, mutation_id, result_updated_at, schema_version, "
                      "stripped_json, left_file_json, created_at, result_revision, request_hash, outcome_json) "
                      "VALUES (?, ?, ?, ?, ?, ?, '{}', NULL, ?, ?, ?, ?)");
    if (!ins.text(transport::randomHex32())
             .text(std::string(canonicalKind))
             .text(docId)
             .text(mutationId)
             .text(updatedAt)
             .integer(schemaVersion)
             .text(createdAt)
             .integer(resultRevision)
             .text(requestHash)
             .text(replayOutcome.dump())
             .done()) {
        throw store::refuse(ErrorCode::Internal, std::string("failed recording document mutation: ") + sqlite3_errmsg(db));
    }
    Statement prune(db, "DELETE FROM document_mutations WHERE kind = ? AND document_id = ? AND id NOT IN ("
                        "SELECT id FROM document_mutations WHERE kind = ? AND document_id = ? "
                        "ORDER BY created_at DESC, id DESC LIMIT ?)");
    if (!prune.text(std::string(canonicalKind))
             .text(docId)
             .text(std::string(canonicalKind))
             .text(docId)
             .integer(kMutationsKeptPerDoc)
             .done()) {
        throw store::refuse(ErrorCode::Internal, std::string("failed pruning document mutations: ") + sqlite3_errmsg(db));
    }
}

// ---- Workflow Row Update Helper --------------------------------------------

void persistWorkflowRow(sqlite3* db, const Row& priorRow, const std::string& userId, const std::string& docId,
                        const Ordered& nextDoc, std::int64_t nextRev, const std::string& nextUpdatedAt,
                        const std::string& actorInstance) {
    const std::string name = nextDoc.contains("name") && nextDoc["name"].is_string()
                                 ? nextDoc["name"].get<std::string>()
                                 : savesql::textOf(priorRow, "name");
    const std::string description = nextDoc.contains("description") && nextDoc["description"].is_string()
                                        ? nextDoc["description"].get<std::string>()
                                        : savesql::optionalText(priorRow, "description").value_or(std::string());
    const std::string tagsJson = nextDoc.contains("tags") && nextDoc["tags"].is_array()
                                     ? savejson::stringify(nextDoc["tags"], 0)
                                     : savesql::optionalText(priorRow, "tags").value_or("[]");
    const std::string settingsJson = nextDoc.contains("settings") && nextDoc["settings"].is_object()
                                         ? savejson::stringify(nextDoc["settings"], 0)
                                         : savesql::optionalText(priorRow, "settings").value_or("{}");
    const std::string access = nextDoc.contains("access") && nextDoc["access"].is_string()
                                   ? nextDoc["access"].get<std::string>()
                                   : savesql::optionalText(priorRow, "access").value_or("private");
    const std::string graphJson = nextDoc.contains("graph") && nextDoc["graph"].is_object()
                                      ? savejson::stringify(nextDoc["graph"], 0)
                                      : savesql::optionalText(priorRow, "graph").value_or(R"({"nodes":[],"edges":[]})");

    Statement upd(db, "UPDATE nodetool_workflows SET name = ?, description = ?, tags = ?, settings = ?, "
                      "access = ?, graph = ?, revision = ?, updated_at = ?, last_writer_instance = ?, "
                      "file_hash = NULL, file_error = NULL WHERE id = ? AND user_id = ?");
    if (!upd.text(name)
             .text(description)
             .text(tagsJson)
             .text(settingsJson)
             .text(access)
             .text(graphJson)
             .integer(nextRev)
             .text(nextUpdatedAt)
             .text(actorInstance)
             .text(docId)
             .text(userId)
             .done()) {
        throw store::refuse(ErrorCode::Internal, std::string("failed updating workflow row: ") + sqlite3_errmsg(db));
    }

    if (!triggers::syncWorkflowTriggers(db, userId, docId, graphJson)) {
        throw store::refuse(ErrorCode::Internal, std::string("failed syncing workflow triggers: ") + sqlite3_errmsg(db));
    }
    syncDocumentAssetRefs(db, "workflow", docId, graphJson, nextUpdatedAt);
}

void persistScriptRow(sqlite3* db, const Row& priorRow, const std::string& userId, const std::string& docId,
                      const Ordered& nextDoc, std::int64_t nextRev, const std::string& nextUpdatedAt) {
    const std::string name = nextDoc.contains("name") && nextDoc["name"].is_string()
                                 ? nextDoc["name"].get<std::string>()
                                 : savesql::textOf(priorRow, "name");
    std::optional<std::string> timelineId = savesql::optionalText(priorRow, "timeline_id");
    if (const auto it = nextDoc.find("timelineId"); it != nextDoc.end()) {
        if (it->is_null()) timelineId = std::nullopt;
        else if (it->is_string()) timelineId = it->get<std::string>();
    }
    std::optional<std::string> storyboardId = savesql::optionalText(priorRow, "storyboard_id");
    if (const auto it = nextDoc.find("storyboardId"); it != nextDoc.end()) {
        if (it->is_null()) storyboardId = std::nullopt;
        else if (it->is_string()) storyboardId = it->get<std::string>();
    }

    std::string innerJson;
    if (nextDoc.contains("document") && nextDoc["document"].is_object() &&
        !(nextDoc.contains("sections") && nextDoc["sections"].is_array())) {
        innerJson = savejson::stringify(nextDoc["document"], 0);
    } else if (nextDoc.contains("name") || nextDoc.contains("timelineId") || nextDoc.contains("storyboardId")) {
        Ordered clean = Ordered::object();
        for (const auto& [k, v] : nextDoc.items()) {
            if (k == "name" || k == "timelineId" || k == "storyboardId") continue;
            clean[k] = v;
        }
        innerJson = savejson::stringify(clean, 0);
    } else {
        innerJson = savejson::stringify(nextDoc, 0);
    }

    Statement upd(db, "UPDATE scripts SET name = ?, document = ?, timeline_id = ?, storyboard_id = ?, "
                      "revision = ?, updated_at = ?, file_hash = NULL, file_error = NULL WHERE id = ? AND user_id = ?");
    upd.text(name).text(innerJson);
    if (timelineId) upd.text(*timelineId);
    else upd.cell(nullptr);
    if (storyboardId) upd.text(*storyboardId);
    else upd.cell(nullptr);
    if (!upd.integer(nextRev).text(nextUpdatedAt).text(docId).text(userId).done()) {
        throw store::refuse(ErrorCode::Internal, std::string("failed updating script row: ") + sqlite3_errmsg(db));
    }
    syncDocumentAssetRefs(db, "script", docId, innerJson, nextUpdatedAt);
}

void persistStoryboardRow(sqlite3* db, const Row& priorRow, const std::string& userId, const std::string& docId,
                          const Ordered& nextDoc, std::int64_t nextRev, const std::string& nextUpdatedAt) {
    const std::string name = nextDoc.contains("name") && nextDoc["name"].is_string()
                                 ? nextDoc["name"].get<std::string>()
                                 : savesql::textOf(priorRow, "name");
    std::optional<std::string> timelineId = savesql::optionalText(priorRow, "timeline_id");
    if (const auto it = nextDoc.find("timelineId"); it != nextDoc.end()) {
        if (it->is_null()) timelineId = std::nullopt;
        else if (it->is_string()) timelineId = it->get<std::string>();
    }

    std::string innerJson;
    if (nextDoc.contains("document") && nextDoc["document"].is_object() &&
        !(nextDoc.contains("shots") && nextDoc["shots"].is_array())) {
        innerJson = savejson::stringify(nextDoc["document"], 0);
    } else if (nextDoc.contains("name") || nextDoc.contains("timelineId")) {
        Ordered clean = Ordered::object();
        for (const auto& [k, v] : nextDoc.items()) {
            if (k == "name" || k == "timelineId") continue;
            clean[k] = v;
        }
        innerJson = savejson::stringify(clean, 0);
    } else {
        innerJson = savejson::stringify(nextDoc, 0);
    }

    Statement upd(db, "UPDATE storyboards SET name = ?, document = ?, timeline_id = ?, "
                      "revision = ?, updated_at = ?, file_hash = NULL, file_error = NULL WHERE id = ? AND user_id = ?");
    upd.text(name).text(innerJson);
    if (timelineId) upd.text(*timelineId);
    else upd.cell(nullptr);
    if (!upd.integer(nextRev).text(nextUpdatedAt).text(docId).text(userId).done()) {
        throw store::refuse(ErrorCode::Internal, std::string("failed updating storyboard row: ") + sqlite3_errmsg(db));
    }
    syncDocumentAssetRefs(db, "storyboard", docId, innerJson, nextUpdatedAt);
}

void persistTimelineRow(sqlite3* db, const Row& priorRow, const std::string& userId, const std::string& docId,
                        const Ordered& nextDoc, std::int64_t nextRev, const std::string& nextUpdatedAt,
                        const std::string& actorInstance) {
    const std::string name = nextDoc.contains("name") && nextDoc["name"].is_string()
                                 ? nextDoc["name"].get<std::string>()
                                 : savesql::textOf(priorRow, "name");
    const auto positiveIntOr = [](const Ordered& obj, const char* key, std::int64_t fallback) -> std::int64_t {
        const auto it = obj.find(key);
        if (it != obj.end() && it->is_number()) {
            const double v = it->get<double>();
            if (std::isfinite(v) && v > 0.0) return static_cast<std::int64_t>(std::llround(v));
        }
        return fallback;
    };
    const auto nonNegIntOpt = [](const Ordered& obj, const char* key) -> std::optional<std::int64_t> {
        const auto it = obj.find(key);
        if (it != obj.end() && it->is_number()) {
            const double v = it->get<double>();
            if (std::isfinite(v) && v >= 0.0) return static_cast<std::int64_t>(std::llround(v));
        }
        return std::nullopt;
    };

    const std::int64_t priorFps = savesql::integerOf(priorRow, "fps");
    const std::int64_t priorWidth = savesql::integerOf(priorRow, "width");
    const std::int64_t priorHeight = savesql::integerOf(priorRow, "height");
    const std::int64_t priorDurationMs = savesql::integerOf(priorRow, "duration_ms");

    const std::int64_t fps = positiveIntOr(nextDoc, "fps", priorFps > 0 ? priorFps : 30);
    const std::int64_t width = positiveIntOr(nextDoc, "width", priorWidth > 0 ? priorWidth : 1920);
    const std::int64_t height = positiveIntOr(nextDoc, "height", priorHeight > 0 ? priorHeight : 1080);

    std::optional<std::int64_t> durationMs = nonNegIntOpt(nextDoc, "durationMs");
    if (!durationMs) durationMs = nonNegIntOpt(nextDoc, "duration_ms");

    const auto computeClipsDuration = [](const Ordered& obj) -> std::optional<std::int64_t> {
        const auto it = obj.find("clips");
        if (it == obj.end() || !it->is_array()) return std::nullopt;
        double maxEnd = 0.0;
        for (const auto& clip : *it) {
            if (!clip.is_object()) continue;
            double start = 0.0;
            double dur = 0.0;
            if (const auto sIt = clip.find("startMs"); sIt != clip.end() && sIt->is_number()) {
                const double v = sIt->get<double>();
                if (std::isfinite(v)) start = v;
            }
            if (const auto dIt = clip.find("durationMs"); dIt != clip.end() && dIt->is_number()) {
                const double v = dIt->get<double>();
                if (std::isfinite(v)) dur = v;
            }
            const double end = start + dur;
            if (end > maxEnd) maxEnd = end;
        }
        return static_cast<std::int64_t>(std::llround(maxEnd));
    };

    std::string innerJson;
    if (nextDoc.contains("document") && nextDoc["document"].is_object() &&
        !(nextDoc.contains("clips") && nextDoc["clips"].is_array())) {
        const Ordered& innerDoc = nextDoc["document"];
        innerJson = savejson::stringify(innerDoc, 0);
        if (const auto computed = computeClipsDuration(innerDoc);
            computed && (!durationMs || *durationMs == priorDurationMs)) {
            durationMs = *computed;
        }
    } else {
        if (const auto computed = computeClipsDuration(nextDoc);
            computed && (!durationMs || *durationMs == priorDurationMs)) {
            durationMs = *computed;
        }
        Ordered clean = Ordered::object();
        for (const auto& [k, v] : nextDoc.items()) {
            if (k == "name" || k == "fps" || k == "width" || k == "height" ||
                k == "durationMs" || k == "duration_ms") {
                continue;
            }
            clean[k] = v;
        }
        innerJson = savejson::stringify(clean, 0);
    }

    const std::int64_t finalDurationMs = durationMs.value_or(priorDurationMs >= 0 ? priorDurationMs : 0);

    Statement upd(db, "UPDATE timeline_sequences SET name = ?, fps = ?, width = ?, height = ?, duration_ms = ?, "
                      "document = ?, revision = ?, updated_at = ?, last_writer_instance = ?, "
                      "file_hash = NULL, file_error = NULL WHERE id = ? AND user_id = ?");
    if (!upd.text(name)
             .integer(fps)
             .integer(width)
             .integer(height)
             .integer(finalDurationMs)
             .text(innerJson)
             .integer(nextRev)
             .text(nextUpdatedAt)
             .text(actorInstance)
             .text(docId)
             .text(userId)
             .done()) {
        throw store::refuse(ErrorCode::Internal, std::string("failed updating timeline row: ") + sqlite3_errmsg(db));
    }
    syncDocumentAssetRefs(db, "timeline", docId, innerJson, nextUpdatedAt);
}

void mapExtraCoreFailure(const nodetool::document_cores::extras::ExtraOpOutcome& res) {
    Json data = {{"code", res.errorCode}};
    if (res.failedIndex) {
        data["failedIndex"] = *res.failedIndex;
    }
    throw store::refuse(ErrorCode::Validation,
                        res.errorMessage.empty() ? ("extra document op failed: " + res.errorCode) : res.errorMessage,
                        std::move(data));
}

void persistImageDocumentRow(sqlite3* db, const Row& priorRow, const std::string& userId, const std::string& docId,
                             const Ordered& nextDoc, std::int64_t nextRev, const std::string& nextUpdatedAt) {
    const std::string serialized = savejson::stringify(nextDoc, 0);
    // Validate sketch constraints (no inline base64 data: URLs, strict ntlayer:<64-hex> blobRefs).
    ExtraDocumentCore validator(ExtraDocumentKind::ImageDocument);
    const auto initRes = validator.init(serialized);
    if (!initRes.ok) {
        mapExtraCoreFailure(initRes);
    }

    const Ordered& root = (nextDoc.contains("sketch") && nextDoc["sketch"].is_object()) ? nextDoc["sketch"] : nextDoc;
    std::int64_t width = savesql::integerOf(priorRow, "width");
    std::int64_t height = savesql::integerOf(priorRow, "height");
    std::string bgColor = savesql::optionalText(priorRow, "background_color").value_or("#ffffff");
    if (width <= 0) width = 1024;
    if (height <= 0) height = 1024;
    if (bgColor.empty()) bgColor = "#ffffff";
    if (const auto cIt = root.find("canvas"); cIt != root.end() && cIt->is_object()) {
        const Ordered& canvas = *cIt;
        if (const auto wIt = canvas.find("width"); wIt != canvas.end() && wIt->is_number()) {
            const double v = wIt->get<double>();
            if (std::isfinite(v) && v > 0.0) width = static_cast<std::int64_t>(std::llround(v));
        }
        if (const auto hIt = canvas.find("height"); hIt != canvas.end() && hIt->is_number()) {
            const double v = hIt->get<double>();
            if (std::isfinite(v) && v > 0.0) height = static_cast<std::int64_t>(std::llround(v));
        }
        if (const auto bIt = canvas.find("backgroundColor");
            bIt != canvas.end() && bIt->is_string() && !bIt->get_ref<const std::string&>().empty()) {
            bgColor = bIt->get<std::string>();
        }
    }

    Statement upd(db, "UPDATE image_documents SET width = ?, height = ?, background_color = ?, document = ?, "
                      "revision = ?, updated_at = ?, file_hash = NULL, file_error = NULL WHERE id = ? AND user_id = ?");
    if (!upd.integer(width)
             .integer(height)
             .text(bgColor)
             .text(serialized)
             .integer(nextRev)
             .text(nextUpdatedAt)
             .text(docId)
             .text(userId)
             .done()) {
        throw store::refuse(ErrorCode::Internal, std::string("failed updating image_document row: ") + sqlite3_errmsg(db));
    }
    syncDocumentAssetRefs(db, "image_document", docId, serialized, nextUpdatedAt);
}

void persistModel3dMetadataScene(sqlite3* db, const Row& priorRow, const std::string& userId, const std::string& docId,
                                 const Ordered& sceneDoc, std::int64_t nextRev, const std::string& nextUpdatedAt) {
    Ordered meta = Ordered::object();
    if (const auto priorMeta = savesql::optionalText(priorRow, "metadata"); priorMeta && !priorMeta->empty()) {
        Ordered parsed = Ordered::parse(*priorMeta, nullptr, false);
        if (!parsed.is_discarded() && parsed.is_object()) meta = std::move(parsed);
    }
    meta["model3d_scene"] = sceneDoc;
    Statement upd(db, "UPDATE nodetool_assets SET metadata = ?, revision = ?, updated_at = ? WHERE id = ? AND user_id = ?");
    if (!upd.text(savejson::stringify(meta, 0)).integer(nextRev).text(nextUpdatedAt).text(docId).text(userId).done()) {
        throw store::refuse(ErrorCode::Internal, std::string("failed updating model3d metadata scene: ") + sqlite3_errmsg(db));
    }
}

void publishAuthoritativeFile(sqlite3* db, const fs::path& database, const FolderRoots& roots,
                              const std::string& userId, const LoadedDoc& loaded, const std::string& mutationId,
                              std::string_view bytesToWrite, bool preservePriorBlob, bool storeNewBlob,
                              std::optional<filebatch::PreparedBatch>& preparedFiles,
                              filebatch::StagedRegistry stagedRegistry,
                              std::shared_ptr<filebatch::Hooks> hooks) {
    const std::string relPath = fileRelPathForAuthoritative(loaded.kind, loaded.row);
    const auto folder = resolveDocumentFolder(db, userId, loaded);
    if (relPath.empty() || !folder) return;
    const fs::path target = folder->folder / wire::pathFromUtf8(relPath);
    if (!store::insideFolder(folder->folder, target)) {
        throw store::refuse(ErrorCode::Validation, "target file path escapes project folder");
    }
    TempStagedFile staged = stageBytesInFolder(folder->folder, bytesToWrite);
    filebatch::FileOp fop;
    fop.kind = filebatch::FileOp::Kind::Publish;
    fop.path = target;
    fop.staged = wire::pathUtf8(staged.path);

    auto prepared = filebatch::PreparedBatch::prepare(
        db, database, std::string(kLiveFileMutationKind), loaded.id, mutationId, {fop}, roots,
        userId, std::move(stagedRegistry), std::move(hooks));
    if (auto* err = std::get_if<wire::WireError>(&prepared)) {
        throw Refusal(std::move(*err));
    }
    preparedFiles.emplace(std::get<filebatch::PreparedBatch>(std::move(prepared)));

    // Strictly under FolderLock (held by PreparedBatch) and strictly before apply() overwrites target:
    // preserve prior bytes into .nodetool/undo-blobs/<sha256> and optionally store new snapshot blob.
    if (preservePriorBlob) {
        if (const auto prior = readFileInFolder(folder->folder, relPath)) {
            (void)storeUndoBlob(folder->folder, *prior);
        }
    }
    if (storeNewBlob) {
        (void)storeUndoBlob(folder->folder, bytesToWrite);
    }

    if (auto applyErr = preparedFiles->apply()) {
        preparedFiles.reset();
        throw Refusal(std::move(*applyErr));
    }
}

void updateAuthoritativeRow(sqlite3* db, const LoadedDoc& loaded, const std::string& userId,
                            std::string_view bytesWritten, std::int64_t nextRev, const std::string& nextUpdatedAt) {
    if (loaded.kind == "game") {
        Statement upd(db, "UPDATE games SET revision = ?, draft_updated_at = ?, updated_at = ? WHERE id = ? AND user_id = ?");
        if (!upd.integer(nextRev).text(nextUpdatedAt).text(nextUpdatedAt).text(loaded.id).text(userId).done()) {
            throw store::refuse(ErrorCode::Internal, std::string("failed updating game row: ") + sqlite3_errmsg(db));
        }
    } else {
        const std::string contentHash = wire::sha256Hex(bytesWritten);
        Statement upd(db, "UPDATE nodetool_assets SET revision = ?, content_hash = ?, size = ?, updated_at = ? "
                          "WHERE id = ? AND user_id = ?");
        if (!upd.integer(nextRev)
                 .text(contentHash)
                 .integer(static_cast<std::int64_t>(bytesWritten.size()))
                 .text(nextUpdatedAt)
                 .text(loaded.id)
                 .text(userId)
                 .done()) {
            throw store::refuse(ErrorCode::Internal, std::string("failed updating asset document row: ") + sqlite3_errmsg(db));
        }
    }
}

void persistColumnDocumentRow(sqlite3* db, const LoadedDoc& loaded, const std::string& userId,
                              const std::string& nextDocJson, std::int64_t nextRev,
                              const std::string& nextUpdatedAt, const std::string& actorInstance) {
    if (loaded.kind == "workflow") {
        const Ordered parsed = Ordered::parse(nextDocJson, nullptr, false);
        if (!parsed.is_object()) {
            throw store::refuse(ErrorCode::Validation, "workflow document must be a JSON object");
        }
        persistWorkflowRow(db, loaded.row, userId, loaded.id, parsed, nextRev, nextUpdatedAt, actorInstance);
        return;
    }
    if (loaded.kind == "script") {
        const Ordered parsed = Ordered::parse(nextDocJson, nullptr, false);
        if (!parsed.is_object()) {
            throw store::refuse(ErrorCode::Validation, "script document must be a JSON object");
        }
        persistScriptRow(db, loaded.row, userId, loaded.id, parsed, nextRev, nextUpdatedAt);
        return;
    }
    if (loaded.kind == "storyboard") {
        const Ordered parsed = Ordered::parse(nextDocJson, nullptr, false);
        if (!parsed.is_object()) {
            throw store::refuse(ErrorCode::Validation, "storyboard document must be a JSON object");
        }
        persistStoryboardRow(db, loaded.row, userId, loaded.id, parsed, nextRev, nextUpdatedAt);
        return;
    }
    if (loaded.kind == "timeline") {
        const Ordered parsed = Ordered::parse(nextDocJson, nullptr, false);
        if (!parsed.is_object()) {
            throw store::refuse(ErrorCode::Validation, "timeline document must be a JSON object");
        }
        persistTimelineRow(db, loaded.row, userId, loaded.id, parsed, nextRev, nextUpdatedAt, actorInstance);
        return;
    }
    if (loaded.kind == "image_document") {
        const Ordered parsed = Ordered::parse(nextDocJson, nullptr, false);
        if (!parsed.is_object()) {
            throw store::refuse(ErrorCode::Validation, "image_document document must be a JSON object");
        }
        persistImageDocumentRow(db, loaded.row, userId, loaded.id, parsed, nextRev, nextUpdatedAt);
        return;
    }
    std::string sql = "UPDATE " + loaded.table + " SET document = ?, revision = ?, updated_at = ?, file_hash = NULL, file_error = NULL";
    sql += " WHERE id = ? AND user_id = ?";

    Statement upd(db, sql);
    upd.text(nextDocJson).integer(nextRev).text(nextUpdatedAt);
    upd.text(loaded.id).text(userId);
    if (!upd.done()) {
        throw store::refuse(ErrorCode::Internal, std::string("failed updating ") + loaded.kind + " row: " + sqlite3_errmsg(db));
    }
    syncDocumentAssetRefs(db, loaded.kind, loaded.id, nextDocJson, nextUpdatedAt);
}

// ---- Build Outcome & Event Envelope ----------------------------------------

struct BuiltMutationReply {
    Json clientOutcome;
    Json replayOutcome;
    wire::ChangeEvent event;
};

BuiltMutationReply buildMutationReply(const LoadedDoc& loaded, std::int64_t newRev, const std::string& updatedAt,
                                      const std::string& mutationId, const std::string& actorInstance,
                                      const std::string& userId, const std::optional<std::string>& rawDeltaJson,
                                      const Json& history, const std::optional<Json>& idMap,
                                      std::optional<std::int64_t> rebasedFrom = std::nullopt) {
    BuiltMutationReply built;
    const std::size_t deltaBytes = rawDeltaJson ? rawDeltaJson->size() : 0U;
    const bool inlineOmitted = rawDeltaJson.has_value() && deltaBytes > kMaxInlineDeltaBytes;
    const bool replayOmitted = inlineOmitted || (rawDeltaJson.has_value() && deltaBytes > kReplayDeltaCapBytes);

    Json outcome = {
        {"kind", loaded.kind},
        {"id", loaded.id},
        {"baseRevision", loaded.revision},
        {"revision", newRev},
        {"updatedAt", updatedAt},
        {"history", history},
        {"replayed", false},
    };
    if (rebasedFrom) {
        outcome["rebasedFrom"] = *rebasedFrom;
    }
    if (idMap && idMap->is_object() && !idMap->empty()) {
        outcome["idMap"] = *idMap;
    }
    Json replay = outcome;
    if (rawDeltaJson) {
        if (inlineOmitted) {
            outcome["deltaOmitted"] = true;
            replay["deltaOmitted"] = true;
        } else {
            Json deltaParsed = Json::parse(*rawDeltaJson, nullptr, false);
            if (!deltaParsed.is_discarded()) {
                outcome["delta"] = deltaParsed;
                if (replayOmitted) {
                    replay["deltaOmitted"] = true;
                } else {
                    replay["delta"] = std::move(deltaParsed);
                }
            }
        }
    }

    wire::ChangeEvent ev;
    ev.kind = loaded.kind;
    ev.id = loaded.id;
    ev.projectId = loaded.projectId;
    ev.change = wire::Change::Updated;
    ev.revision = wire::Revision{updatedAt, loaded.schemaVersion > 0 ? std::optional<std::int64_t>(loaded.schemaVersion) : std::nullopt, newRev};
    ev.writerInstance = actorInstance;
    ev.ownerId = userId;
    ev.baseRev = loaded.revision;
    ev.mutationId = mutationId;
    ev.history = history;
    if (rawDeltaJson) {
        if (inlineOmitted) {
            ev.deltaOmitted = true;
        } else {
            ev.deltaJson = *rawDeltaJson;
        }
    }

    built.clientOutcome = std::move(outcome);
    built.replayOutcome = std::move(replay);
    built.event = std::move(ev);
    return built;
}

// ---- Read Handlers ---------------------------------------------------------

ReadOutcome handleGetSnapshot(sqlite3* db, const ReadRequest& request) {
    const Json input = request.input.empty() ? Json::object() : Json::parse(request.input, nullptr, false);
    if (!input.is_object()) {
        return {wire::WireError::make(ErrorCode::Validation, "documents.getSnapshot input must be a JSON object"), {}, {}, {}};
    }
    const std::string_view kind = requireCanonicalKind(input);
    const std::string id = requireId(input);
    const store::Scope scope = store::Scope::of(input);
    const LoadedDoc loaded = loadOwnedScoped(db, request.userId, kind, id, scope);
    const Ordered doc = documentPayloadOf(db, request.userId, loaded);
    const Json history = queryHistorySummary(db, kind, loaded.id);

    Ordered out = Ordered::object();
    out["kind"] = loaded.kind;
    out["id"] = loaded.id;
    out["projectId"] = loaded.projectId;
    out["document"] = doc;
    out["revision"] = loaded.revision;
    out["updatedAt"] = loaded.updatedAt;
    out["schemaVersion"] = loaded.schemaVersion;
    out["history"] = Ordered::parse(history.dump());
    if (const auto cIt = input.find("__cursor"); cIt != input.end() && cIt->is_object()) {
        out["cursor"] = Ordered::parse(cIt->dump());
    }
    std::string body = savejson::stringify(out, 0);
    if (body.size() > request.maxReplyBytes) {
        throw store::refuse(ErrorCode::TooLarge, "snapshot exceeds payload limit", {{"limit", request.maxReplyBytes}});
    }
    return {std::nullopt, std::move(body), {}, "{}"};
}

ReadOutcome handleGetDeltasSince(sqlite3* db, const ReadRequest& request) {
    const Json input = request.input.empty() ? Json::object() : Json::parse(request.input, nullptr, false);
    if (!input.is_object()) {
        return {wire::WireError::make(ErrorCode::Validation, "documents.getDeltasSince input must be a JSON object"), {}, {}, {}};
    }
    const std::string_view kind = requireCanonicalKind(input);
    const std::string id = requireId(input);
    const std::int64_t fromRevision = requireNonNegativeInt(input, "fromRevision");
    const store::Scope scope = store::Scope::of(input);
    const LoadedDoc loaded = loadOwnedScoped(db, request.userId, kind, id, scope);
    const Json history = queryHistorySummary(db, kind, loaded.id);

    bool fullReloadRequired = false;
    Json deltas = Json::array();
    if (fromRevision > loaded.revision) {
        fullReloadRequired = true;
    } else if (fromRevision < loaded.revision) {
        Statement q(db, "SELECT base_revision, revision, transition_type, mutation_id, actor_instance, "
                        "delta_json, delta_omitted FROM document_revision_deltas "
                        "WHERE kind = ? AND document_id = ? AND revision > ? ORDER BY revision ASC");
        q.text(loaded.kind).text(loaded.id).integer(fromRevision);
        std::int64_t expectedBase = fromRevision;
        while (q.row()) {
            const Row r = q.all();
            const std::int64_t baseRev = savesql::integerOf(r, "base_revision");
            const std::int64_t rev = savesql::integerOf(r, "revision");
            const bool omitted = savesql::integerOf(r, "delta_omitted") != 0;
            const auto rawDelta = savesql::optionalText(r, "delta_json");
            if (baseRev != expectedBase || omitted || !rawDelta) {
                fullReloadRequired = true;
                deltas = Json::array();
                break;
            }
            Json parsedDelta = Json::parse(*rawDelta, nullptr, false);
            if (parsedDelta.is_discarded()) {
                fullReloadRequired = true;
                deltas = Json::array();
                break;
            }
            Json entry = {
                {"baseRevision", baseRev},
                {"revision", rev},
                {"transitionType", savesql::textOf(r, "transition_type")},
                {"actorInstance", savesql::textOf(r, "actor_instance")},
                {"delta", std::move(parsedDelta)},
            };
            if (const auto mut = savesql::optionalText(r, "mutation_id"); mut && !mut->empty()) {
                entry["mutationId"] = *mut;
            }
            deltas.push_back(std::move(entry));
            expectedBase = rev;
        }
        store::requireOk(db, q, "getDeltasSince query");
        if (!fullReloadRequired && expectedBase != loaded.revision) {
            fullReloadRequired = true;
            deltas = Json::array();
        }
    }

    Json out = {
        {"kind", loaded.kind},
        {"id", loaded.id},
        {"currentRevision", loaded.revision},
        {"updatedAt", loaded.updatedAt},
        {"fullReloadRequired", fullReloadRequired},
        {"deltas", std::move(deltas)},
        {"history", history},
    };
    std::string body = out.dump();
    if (body.size() > request.maxReplyBytes) {
        throw store::refuse(ErrorCode::TooLarge, "deltas response exceeds payload limit", {{"limit", request.maxReplyBytes}});
    }
    return {std::nullopt, std::move(body), {}, "{}"};
}

ReadOutcome handleUiHintRead(sqlite3* db, const ReadRequest& request) {
    const Json input = request.input.empty() ? Json::object() : Json::parse(request.input, nullptr, false);
    if (!input.is_object()) {
        return {wire::WireError::make(ErrorCode::Validation, "documents.uiHint input must be a JSON object"), {}, {}, {}};
    }
    const std::string_view kind = requireCanonicalKind(input);
    const std::string id = requireId(input);
    const std::string hintType = store::stringOf(input, "hintType");
    if (hintType != "focus_nodes" && hintType != "timeline_seek" && hintType != "switch_tab") {
        throw store::refuse(ErrorCode::Validation, "hintType must be focus_nodes, timeline_seek, or switch_tab");
    }
    const auto payloadIt = input.find("payload");
    if (payloadIt == input.end() || !payloadIt->is_object()) {
        throw store::refuse(ErrorCode::Validation, "documents.uiHint requires a JSON object payload");
    }
    const store::Scope scope = store::Scope::of(input);
    const LoadedDoc loaded = loadOwnedScoped(db, request.userId, kind, id, scope);
    Json meta = {
        {"kind", loaded.kind},
        {"id", loaded.id},
        {"projectId", loaded.projectId},
        {"hintType", hintType},
        {"payload", *payloadIt},
    };
    if (const std::string inst = store::stringOf(input, "editingInstance"); !inst.empty()) {
        meta["editingInstance"] = inst;
    }
    return {std::nullopt, {}, {}, meta.dump()};
}

// ---- Write Handlers --------------------------------------------------------

void mapWorkflowCoreFailure(const nodetool::document_cores::workflow::WorkflowOpOutcome& res) {
    Json data = {{"code", res.errorCode}};
    if (res.errorCode == "missing_node_type_contract") {
        data["conflictCode"] = "missing_node_type_contract";
    }
    if (res.failedIndex) {
        data["failedIndex"] = *res.failedIndex;
    }
    throw store::refuse(ErrorCode::Validation,
                        res.errorMessage.empty() ? ("workflow op failed: " + res.errorCode) : res.errorMessage,
                        std::move(data));
}

void mapScriptCoreFailure(const nodetool::document_cores::script::ScriptOpOutcome& res) {
    Json data = {{"code", res.errorCode}};
    if (res.failedIndex) {
        data["failedIndex"] = *res.failedIndex;
    }
    throw store::refuse(ErrorCode::Validation,
                        res.errorMessage.empty() ? ("script op failed: " + res.errorCode) : res.errorMessage,
                        std::move(data));
}

void mapStoryboardCoreFailure(const nodetool::document_cores::storyboard::StoryboardOpOutcome& res) {
    Json data = {{"code", res.errorCode}};
    if (res.failedIndex) {
        data["failedIndex"] = *res.failedIndex;
    }
    throw store::refuse(ErrorCode::Validation,
                        res.errorMessage.empty() ? ("storyboard op failed: " + res.errorCode) : res.errorMessage,
                        std::move(data));
}

void mapTimelineCoreFailure(const nodetool::document_cores::timeline::TimelineOpOutcome& res) {
    Json data = {{"code", res.errorCode}};
    if (res.failedIndex) {
        data["failedIndex"] = *res.failedIndex;
    }
    throw store::refuse(ErrorCode::Validation,
                        res.errorMessage.empty() ? ("timeline op failed: " + res.errorCode) : res.errorMessage,
                        std::move(data));
}

std::string_view representativeOpForTimelineDomain(nodetool::document_cores::timeline::MutationDomain domain) noexcept {
    using nodetool::document_cores::timeline::MutationDomain;
    switch (domain) {
        case MutationDomain::Markers: return "markers.add";
        case MutationDomain::Clips: return "addClip";
        case MutationDomain::Tracks: return "createTrack";
        case MutationDomain::Meta: return "setTimelineMeta";
        case MutationDomain::Global: return "replaceTimeline";
    }
    return "replaceTimeline";
}

bool canRebaseTimelineIndependent(sqlite3* db, const LoadedDoc& loaded, std::int64_t expectedRevision,
                                  const Ordered& opObj) {
    if (expectedRevision < 0 || expectedRevision >= loaded.revision) return false;
    const auto opNameIt = opObj.find("op");
    if (opNameIt == opObj.end() || !opNameIt->is_string()) return false;
    const std::string& incomingOpName = opNameIt->get_ref<const std::string&>();

    std::vector<std::string_view> interveningRepOps;
    Statement q(db, "SELECT base_revision, revision, delta_json, delta_omitted FROM document_revision_deltas "
                    "WHERE kind = 'timeline' AND document_id = ? AND revision > ? ORDER BY revision ASC");
    q.text(loaded.id).integer(expectedRevision);
    std::int64_t expectedBase = expectedRevision;
    while (q.row()) {
        const Row r = q.all();
        const std::int64_t baseRev = savesql::integerOf(r, "base_revision");
        const std::int64_t rev = savesql::integerOf(r, "revision");
        const bool omitted = savesql::integerOf(r, "delta_omitted") != 0;
        const auto rawDelta = savesql::optionalText(r, "delta_json");
        if (baseRev != expectedBase || omitted || !rawDelta || rawDelta->empty()) {
            return false;
        }
        const Ordered parsedDelta = Ordered::parse(*rawDelta, nullptr, false);
        if (parsedDelta.is_discarded() || !parsedDelta.is_object()) {
            return false;
        }
        const auto domain = nodetool::document_cores::timeline::classifyDeltaDomain(parsedDelta);
        interveningRepOps.push_back(representativeOpForTimelineDomain(domain));
        expectedBase = rev;
    }
    store::requireOk(db, q, "allowIndependent timeline delta lookup");
    if (expectedBase != loaded.revision || interveningRepOps.empty()) {
        return false;
    }
    return nodetool::document_cores::timeline::canRebaseIndependent(incomingOpName, interveningRepOps);
}

std::string loadExtraCoreInitJson(sqlite3* db, const std::string& userId, const LoadedDoc& loaded,
                                  bool& model3dFileIsJsonOut) {
    model3dFileIsJsonOut = false;
    if (loaded.kind == "image_document" || loaded.kind == "application" || loaded.kind == "jsscript") {
        return savesql::textOf(loaded.row, "document");
    }
    if (loaded.kind == "game") {
        const std::string rel = fileRelPathForAuthoritative(loaded.kind, loaded.row);
        if (const auto bytes = readProjectFileBytes(db, userId, loaded, rel); bytes && !bytes->empty()) {
            return *bytes;
        }
        return {};
    }
    if (loaded.kind == "text-document") {
        return savejson::stringify(documentPayloadOf(db, userId, loaded), 0);
    }
    if (loaded.kind == "model3d") {
        const std::string rel = fileRelPathForAuthoritative(loaded.kind, loaded.row);
        const auto bytes = readProjectFileBytes(db, userId, loaded, rel);
        if (!bytes || bytes->empty()) {
            model3dFileIsJsonOut = true;
            return {};
        }
        if (bytes->front() == '{') {
            const Ordered parsed = Ordered::parse(*bytes, nullptr, false);
            if (!parsed.is_discarded() && parsed.is_object()) {
                model3dFileIsJsonOut = true;
                return *bytes;
            }
        }
        if (const auto metaText = savesql::optionalText(loaded.row, "metadata"); metaText && !metaText->empty()) {
            const Ordered meta = Ordered::parse(*metaText, nullptr, false);
            if (!meta.is_discarded() && meta.is_object() && meta.contains("model3d_scene") &&
                meta["model3d_scene"].is_object()) {
                return savejson::stringify(meta["model3d_scene"], 0);
            }
        }
        return {};
    }
    return {};
}

void persistExtraCoreDocument(sqlite3* db, const fs::path& database, const FolderRoots& roots,
                              const std::string& userId, const LoadedDoc& loaded, const std::string& mutationId,
                              const std::string& actorInstance, ExtraDocumentKind extraKind, const Ordered& nextDoc,
                              bool model3dFileIsJson, std::int64_t nextRev, const std::string& nextUpdatedAt,
                              std::optional<filebatch::PreparedBatch>& preparedFiles,
                              filebatch::StagedRegistry stagedRegistry,
                              std::shared_ptr<filebatch::Hooks> hooks) {
    switch (extraKind) {
        case ExtraDocumentKind::ImageDocument:
            persistImageDocumentRow(db, loaded.row, userId, loaded.id, nextDoc, nextRev, nextUpdatedAt);
            return;
        case ExtraDocumentKind::Application:
        case ExtraDocumentKind::JsScript:
            persistColumnDocumentRow(db, loaded, userId, savejson::stringify(nextDoc, 0), nextRev, nextUpdatedAt, actorInstance);
            return;
        case ExtraDocumentKind::Game: {
            const std::string bytes = savejson::stringify(nextDoc, 0);
            publishAuthoritativeFile(db, database, roots, userId, loaded, mutationId, bytes, true, false,
                                     preparedFiles, std::move(stagedRegistry), std::move(hooks));
            updateAuthoritativeRow(db, loaded, userId, bytes, nextRev, nextUpdatedAt);
            return;
        }
        case ExtraDocumentKind::TextDocument: {
            const std::string text = (nextDoc.contains("content") && nextDoc["content"].is_string())
                                         ? nextDoc["content"].get<std::string>()
                                         : nextDoc.value("text", std::string{});
            publishAuthoritativeFile(db, database, roots, userId, loaded, mutationId, text, false, false,
                                     preparedFiles, std::move(stagedRegistry), std::move(hooks));
            updateAuthoritativeRow(db, loaded, userId, text, nextRev, nextUpdatedAt);
            return;
        }
        case ExtraDocumentKind::Model3d: {
            if (model3dFileIsJson) {
                const std::string bytes = savejson::stringify(nextDoc, 0);
                publishAuthoritativeFile(db, database, roots, userId, loaded, mutationId, bytes, true, false,
                                         preparedFiles, std::move(stagedRegistry), std::move(hooks));
                updateAuthoritativeRow(db, loaded, userId, bytes, nextRev, nextUpdatedAt);
            } else {
                persistModel3dMetadataScene(db, loaded.row, userId, loaded.id, nextDoc, nextRev, nextUpdatedAt);
            }
            return;
        }
    }
}

RowWriteOutcome handleApplyOpOrBatch(sqlite3* db, const fs::path& database, const FolderRoots& roots,
                                     const WriteRequest& request, bool isBatch,
                                     filebatch::StagedRegistry stagedRegistry,
                                     std::shared_ptr<filebatch::Hooks> hooks) {
    const Ordered body = request.input.empty() ? Ordered::object() : Ordered::parse(request.input, nullptr, false);
    if (!body.is_object()) {
        throw store::refuse(ErrorCode::Validation, request.method + " input must be a JSON object");
    }
    const Json bodyJson = Json::parse(body.dump());
    const std::string_view kind = requireCanonicalKind(bodyJson);
    const std::string reqId = requireId(bodyJson);
    const std::string mutationId = requireMutationId(bodyJson);
    const std::int64_t expectedRevision = requireNonNegativeInt(bodyJson, "expectedRevision");

    std::string idSeed = store::stringOf(bodyJson, "idSeed");
    if (idSeed.empty()) idSeed = mutationId;
    else if (!isLowerHex32(idSeed)) {
        throw store::refuse(ErrorCode::Validation, "idSeed must be 32 lowercase hex characters");
    }
    const std::string label = store::stringOf(bodyJson, "label");
    const std::string groupId = store::stringOf(bodyJson, "groupId");
    const bool allowIndependent = optionalBool(bodyJson, "allowIndependent", false);
    const std::string requiresMutationId = store::stringOf(bodyJson, "requiresMutationId");
    if (!requiresMutationId.empty() && !isLowerHex32(requiresMutationId)) {
        throw store::refuse(ErrorCode::Validation, "requiresMutationId must be 32 lowercase hex characters");
    }
    const std::string editingInstance = store::stringOf(bodyJson, "editingInstance");
    const std::string actorInstance = editingInstance.empty() ? request.defaultWriterInstance : editingInstance;

    std::string contractsJson;
    if (const auto cIt = body.find("nodeTypeContracts"); cIt != body.end() && !cIt->is_null()) {
        if (!cIt->is_object()) {
            throw store::refuse(ErrorCode::Validation, "nodeTypeContracts must be an object");
        }
        contractsJson = savejson::stringify(*cIt, 0);
    }

    std::string opOrOpsJson;
    Json hashFields;
    if (!isBatch) {
        const auto opIt = body.find("op");
        if (opIt == body.end() || !opIt->is_object()) {
            throw store::refuse(ErrorCode::Validation, "documents.applyOp requires an op object");
        }
        opOrOpsJson = savejson::stringify(*opIt, 0);
        hashFields = {
            {"method", "applyOp"},
            {"kind", std::string(kind)},
            {"id", reqId},
            {"op", bodyJson.at("op")},
            {"idSeed", idSeed},
            {"label", label},
            {"groupId", groupId},
            {"allowIndependent", allowIndependent},
            {"requiresMutationId", requiresMutationId},
        };
    } else {
        const auto opsIt = body.find("ops");
        if (opsIt == body.end() || !opsIt->is_array() || opsIt->empty() || opsIt->size() > kMaxBatchOps) {
            throw store::refuse(ErrorCode::Validation, "documents.applyBatch requires between 1 and 64 operations");
        }
        opOrOpsJson = savejson::stringify(*opsIt, 0);
        hashFields = {
            {"method", "applyBatch"},
            {"kind", std::string(kind)},
            {"id", reqId},
            {"ops", bodyJson.at("ops")},
            {"idSeed", idSeed},
            {"label", label},
            {"groupId", groupId},
        };
    }
    const std::string requestHash = computeRequestHash(hashFields);
    const store::Scope scope = store::Scope::of(bodyJson);

    std::optional<filebatch::PreparedBatch> preparedFiles;
    bool committed = false;
    auto rollbackFilesSafely = [&]() noexcept {
        if (committed || !preparedFiles) return;
        try {
            preparedFiles->rollbackApplied();
        } catch (...) { // NOLINT(bugprone-empty-catch): best-effort cleanup in error path
        }
        preparedFiles.reset();
    };

    try {
        savesql::Transaction tx(db);
        if (!tx.open()) throw store::refuse(ErrorCode::Busy, "the database is busy");

        const LoadedDoc loaded = loadOwnedScoped(db, request.userId, kind, reqId, scope);
        if (auto replayed = checkIdempotentMutation(db, kind, loaded.id, mutationId, requestHash)) {
            return std::move(*replayed);
        }

        if (!isBatch && !requiresMutationId.empty()) {
            Statement dep(db, "SELECT 1 FROM document_mutations WHERE kind = ? AND document_id = ? AND mutation_id = ? LIMIT 1");
            if (!dep.text(loaded.kind).text(loaded.id).text(requiresMutationId).row()) {
                store::requireOk(db, dep, "requiresMutationId check");
                throw store::refuse(ErrorCode::Conflict,
                                    "Required mutation \"" + requiresMutationId + "\" has not been committed",
                                    {{"code", "dependency_failed"},
                                     {"conflictCode", "dependency_failed"},
                                     {"currentRevision", loaded.revision},
                                     {"currentUpdatedAt", loaded.updatedAt},
                                     {"requiresMutationId", requiresMutationId}});
            }
        }

        std::optional<std::int64_t> rebasedFrom;
        if (loaded.revision != expectedRevision) {
            if (!isBatch && allowIndependent && kind == "timeline" &&
                canRebaseTimelineIndependent(db, loaded, expectedRevision, body.at("op"))) {
                rebasedFrom = expectedRevision;
            } else {
                throw store::refuse(ErrorCode::Conflict,
                                    "Expected revision " + std::to_string(expectedRevision) + ", current revision is " +
                                        std::to_string(loaded.revision),
                                    {{"code", "revision_conflict"},
                                     {"conflictCode", "revision_conflict"},
                                     {"currentRevision", loaded.revision},
                                     {"currentUpdatedAt", loaded.updatedAt}});
            }
        }

        const std::int64_t nextRev = loaded.revision + 1;
        const std::string nextUpdatedAt = store::nextIsoAfter(loaded.updatedAt);
        std::string forwardDelta;
        std::string inverseDelta;
        std::optional<Json> idMap;
        Ordered beforeDocStorage;
        Ordered afterDocStorage;
        const Ordered* beforeDocForCoalesce = nullptr;
        const Ordered* afterDocForCoalesce = nullptr;

        if (kind == "workflow") {
            const Ordered currentDoc = documentPayloadOf(db, request.userId, loaded);
            workflow_core core;
            const auto initRes = core.init(savejson::stringify(currentDoc, 0));
            if (!initRes.ok) {
                throw store::refuse(ErrorCode::Corrupt, "failed initializing workflow core: " + initRes.errorMessage);
            }
            const auto res = isBatch ? core.applyBatch(opOrOpsJson, idSeed, contractsJson)
                                     : core.applyOp(opOrOpsJson, idSeed, 0, contractsJson);
            if (!res.ok) {
                mapWorkflowCoreFailure(res);
            }
            forwardDelta = savejson::stringify(res.delta, 0);
            inverseDelta = savejson::stringify(res.inverseDelta, 0);
            if (res.idMap.is_object() && !res.idMap.empty()) {
                idMap = Json::parse(savejson::stringify(res.idMap, 0));
            }
            persistWorkflowRow(db, loaded.row, request.userId, loaded.id, res.document, nextRev, nextUpdatedAt, actorInstance);
        } else if (kind == "script") {
            const Ordered currentDoc = documentPayloadOf(db, request.userId, loaded);
            const Ordered env = buildCoreEnvelope(loaded, currentDoc);
            script_core core;
            const auto initRes = core.init(savejson::stringify(env, 0));
            if (!initRes.ok) {
                throw store::refuse(ErrorCode::Corrupt, "failed initializing script core: " + initRes.errorMessage);
            }
            const auto res = isBatch ? core.applyBatch(opOrOpsJson, idSeed)
                                     : core.applyOp(opOrOpsJson, idSeed, 0);
            if (!res.ok) {
                mapScriptCoreFailure(res);
            }
            forwardDelta = savejson::stringify(res.delta, 0);
            inverseDelta = savejson::stringify(res.inverseDelta, 0);
            if (res.idMap.is_object() && !res.idMap.empty()) {
                idMap = Json::parse(savejson::stringify(res.idMap, 0));
            }
            persistScriptRow(db, loaded.row, request.userId, loaded.id, res.document, nextRev, nextUpdatedAt);
        } else if (kind == "storyboard") {
            const Ordered currentDoc = documentPayloadOf(db, request.userId, loaded);
            const Ordered env = buildCoreEnvelope(loaded, currentDoc);
            storyboard_core core;
            const auto initRes = core.init(savejson::stringify(env, 0));
            if (!initRes.ok) {
                throw store::refuse(ErrorCode::Corrupt, "failed initializing storyboard core: " + initRes.errorMessage);
            }
            const auto res = isBatch ? core.applyBatch(opOrOpsJson, idSeed)
                                     : core.applyOp(opOrOpsJson, idSeed, 0);
            if (!res.ok) {
                mapStoryboardCoreFailure(res);
            }
            forwardDelta = savejson::stringify(res.delta, 0);
            inverseDelta = savejson::stringify(res.inverseDelta, 0);
            if (res.idMap.is_object() && !res.idMap.empty()) {
                idMap = Json::parse(savejson::stringify(res.idMap, 0));
            }
            persistStoryboardRow(db, loaded.row, request.userId, loaded.id, res.document, nextRev, nextUpdatedAt);
        } else if (kind == "timeline") {
            beforeDocStorage = documentPayloadOf(db, request.userId, loaded);
            timeline_core core;
            const auto initRes = core.init(savejson::stringify(beforeDocStorage, 0));
            if (!initRes.ok) {
                throw store::refuse(ErrorCode::Corrupt, "failed initializing timeline core: " + initRes.errorMessage);
            }
            const auto res = isBatch ? core.applyBatch(opOrOpsJson, idSeed)
                                     : core.applyOp(opOrOpsJson, idSeed, 0);
            if (!res.ok) {
                mapTimelineCoreFailure(res);
            }
            forwardDelta = savejson::stringify(res.delta, 0);
            inverseDelta = savejson::stringify(res.inverseDelta, 0);
            if (res.idMap.is_object() && !res.idMap.empty()) {
                idMap = Json::parse(savejson::stringify(res.idMap, 0));
            }
            afterDocStorage = res.document;
            beforeDocForCoalesce = &beforeDocStorage;
            afterDocForCoalesce = &afterDocStorage;
            persistTimelineRow(db, loaded.row, request.userId, loaded.id, afterDocStorage, nextRev, nextUpdatedAt, actorInstance);
        } else if (const auto extraKind = nodetool::document_cores::extras::parseExtraDocumentKind(kind)) {
            bool model3dFileIsJson = false;
            const std::string initJson = loadExtraCoreInitJson(db, request.userId, loaded, model3dFileIsJson);
            ExtraDocumentCore core(*extraKind);
            const auto initRes = core.init(initJson);
            if (!initRes.ok) {
                mapExtraCoreFailure(initRes);
            }
            beforeDocStorage = core.document();
            const auto res = isBatch ? core.applyBatch(opOrOpsJson, idSeed)
                                     : core.applyOp(opOrOpsJson, idSeed, 0);
            if (!res.ok) {
                mapExtraCoreFailure(res);
            }
            if (res.changed) {
                forwardDelta = savejson::stringify(res.delta, 0);
                inverseDelta = savejson::stringify(res.inverseDelta, 0);
            } else {
                forwardDelta = emptyExtraDeltaJson(*extraKind);
                inverseDelta = forwardDelta;
            }
            if (res.idMap.is_object() && !res.idMap.empty()) {
                idMap = Json::parse(savejson::stringify(res.idMap, 0));
            }
            afterDocStorage = res.document;
            beforeDocForCoalesce = &beforeDocStorage;
            afterDocForCoalesce = &afterDocStorage;
            persistExtraCoreDocument(db, database, roots, request.userId, loaded, mutationId, actorInstance,
                                     *extraKind, afterDocStorage, model3dFileIsJson, nextRev, nextUpdatedAt,
                                     preparedFiles, std::move(stagedRegistry), hooks);
        } else {
            throw store::refuse(ErrorCode::Unsupported, "unknown live document kind: " + std::string(kind));
        }

        const bool deltaOmitted = forwardDelta.size() > kMaxInlineDeltaBytes;
        const bool prunedUndo = pushUndoEntry(
            db, kind, loaded.id, request.userId, request.userId, actorInstance, mutationId,
            loaded.revision, nextRev, label, groupId, "delta", forwardDelta, inverseDelta, nextUpdatedAt,
            beforeDocForCoalesce, afterDocForCoalesce);
        appendRevisionDelta(db, kind, loaded.id, request.userId, loaded.revision, nextRev, "apply",
                            mutationId, actorInstance, forwardDelta, deltaOmitted, forwardDelta.size(), nextUpdatedAt);

        const Json history = queryHistorySummary(db, kind, loaded.id);
        auto built = buildMutationReply(loaded, nextRev, nextUpdatedAt, mutationId, actorInstance,
                                        request.userId, forwardDelta, history, idMap, rebasedFrom);
        recordLiveMutation(db, kind, loaded.id, mutationId, nextRev, nextUpdatedAt, loaded.schemaVersion,
                           requestHash, built.replayOutcome, nextUpdatedAt);

        if (preparedFiles) {
            Statement insFileMut(db, "INSERT OR IGNORE INTO document_mutations "
                                     "(id, kind, document_id, mutation_id, result_updated_at, schema_version, "
                                     "stripped_json, left_file_json, created_at) VALUES (?, ?, ?, ?, ?, 0, '{}', NULL, ?)");
            (void)insFileMut.text(transport::randomHex32())
                .text(std::string(kLiveFileMutationKind))
                .text(loaded.id)
                .text(mutationId)
                .text(nextUpdatedAt)
                .text(nextUpdatedAt)
                .done();
            preparedFiles->beforeCommit();
        }

        std::string payload = built.clientOutcome.dump();
        if (payload.size() > request.maxReplyBytes) {
            throw store::refuse(ErrorCode::TooLarge, "mutation reply exceeds payload limit", {{"limit", request.maxReplyBytes}});
        }
        if (!tx.commit()) {
            rollbackFilesSafely();
            throw store::refuse(ErrorCode::Internal, "documents live write commit failed: " + tx.commitError().message);
        }
        committed = true;
        if (preparedFiles) {
            try {
                (void)preparedFiles->afterDurableCommit(db, true);
            } catch (...) { // NOLINT(bugprone-empty-catch): commit is durable; cleanup is best-effort
            }
            preparedFiles.reset();
        }
        if (prunedUndo) {
            (void)sweepUnreferencedUndoBlobs(db, database, request.userId, loaded.projectId, false);
        }

        RowWriteOutcome out;
        out.result = "{}";
        out.payload = std::move(payload);
        out.events.push_back(std::move(built.event));
        if (isColumnBackedJsonKind(kind) && !savesql::textOf(loaded.row, "file_path").empty()) {
            out.dirtyJsonDoc = {loaded.kind, loaded.id};
        }
        return out;
    } catch (...) {
        rollbackFilesSafely();
        throw;
    }
}

RowWriteOutcome handleCommitPatch(sqlite3* db, const fs::path& database, const FolderRoots& roots,
                                  const WriteRequest& request, filebatch::StagedRegistry stagedRegistry,
                                  std::shared_ptr<filebatch::Hooks> hooks) {
    const Json input = request.input.empty() ? Json::object() : Json::parse(request.input, nullptr, false);
    if (!input.is_object()) {
        throw store::refuse(ErrorCode::Validation, "documents.commitPatch input must be a JSON object");
    }
    const std::string_view kind = requireCanonicalKind(input);
    const std::string reqId = requireId(input);
    const std::string mutationId = requireMutationId(input);
    const std::int64_t expectedRevision = requireNonNegativeInt(input, "expectedRevision");

    const std::string payloadFormat = store::stringOf(input, "payloadFormat");
    if (payloadFormat != "patch" && payloadFormat != "snapshot_ref") {
        throw store::refuse(ErrorCode::Validation, "commitPatch payloadFormat must be \"patch\" or \"snapshot_ref\"");
    }
    const auto fwdIt = input.find("forwardPayload");
    const auto invIt = input.find("inversePayload");
    if (fwdIt == input.end() || !fwdIt->is_string() || invIt == input.end() || !invIt->is_string()) {
        throw store::refuse(ErrorCode::Validation, "commitPatch requires string forwardPayload and inversePayload");
    }
    const std::string forwardPayload = fwdIt->get<std::string>();
    const std::string inversePayload = invIt->get<std::string>();
    const std::string label = store::stringOf(input, "label");
    const std::string groupId = store::stringOf(input, "groupId");
    const std::string editingInstance = store::stringOf(input, "editingInstance");
    const std::string actorInstance = editingInstance.empty() ? request.defaultWriterInstance : editingInstance;

    std::optional<std::string> nextDocJson;
    if (const auto ndIt = input.find("nextDocumentJson"); ndIt != input.end() && !ndIt->is_null()) {
        if (!ndIt->is_string()) {
            throw store::refuse(ErrorCode::Validation, "nextDocumentJson must be a string");
        }
        nextDocJson = ndIt->get<std::string>();
    }
    std::optional<std::string> rawDeltaJson;
    if (const auto dIt = input.find("delta"); dIt != input.end() && !dIt->is_null()) {
        if (!dIt->is_object()) {
            throw store::refuse(ErrorCode::Validation, "delta must be an object");
        }
        rawDeltaJson = dIt->dump();
    }

    Json hashFields = {
        {"method", "commitPatch"},
        {"kind", std::string(kind)},
        {"id", reqId},
        {"payloadFormat", payloadFormat},
        {"nextDocumentJson", nextDocJson ? Json(*nextDocJson) : Json(nullptr)},
        {"fileBytes", request.binaryPayload.empty() ? Json(nullptr) : Json{{"__bytes__", bytesToHex(request.binaryPayload)}}},
        {"forwardPayload", forwardPayload},
        {"inversePayload", inversePayload},
        {"label", label},
        {"groupId", groupId},
    };
    const std::string requestHash = computeRequestHash(hashFields);
    const store::Scope scope = store::Scope::of(input);

    std::optional<filebatch::PreparedBatch> preparedFiles;
    bool committed = false;
    auto rollbackFilesSafely = [&]() noexcept {
        if (committed || !preparedFiles) return;
        try {
            preparedFiles->rollbackApplied();
        } catch (...) { // NOLINT(bugprone-empty-catch): best-effort cleanup in error path
        }
        preparedFiles.reset();
    };

    try {
        savesql::Transaction tx(db);
        if (!tx.open()) throw store::refuse(ErrorCode::Busy, "the database is busy");

        const LoadedDoc loaded = loadOwnedScoped(db, request.userId, kind, reqId, scope);
        if (auto replayed = checkIdempotentMutation(db, kind, loaded.id, mutationId, requestHash)) {
            return std::move(*replayed);
        }
        if (loaded.revision != expectedRevision) {
            throw store::refuse(ErrorCode::Conflict,
                                "Expected revision " + std::to_string(expectedRevision) + ", current revision is " +
                                    std::to_string(loaded.revision),
                                {{"code", "revision_conflict"},
                                 {"conflictCode", "revision_conflict"},
                                 {"currentRevision", loaded.revision},
                                 {"currentUpdatedAt", loaded.updatedAt}});
        }

        const std::int64_t nextRev = loaded.revision + 1;
        const std::string nextUpdatedAt = store::nextIsoAfter(loaded.updatedAt);
        std::string beforeTextStorage;
        std::string afterTextStorage;
        const std::string* beforeTextForCoalesce = nullptr;
        const std::string* afterTextForCoalesce = nullptr;

        if (isFileAuthoritativeKind(kind)) {
            const std::string relPath = fileRelPathForAuthoritative(kind, loaded.row);
            const auto folder = resolveDocumentFolder(db, request.userId, loaded);
            std::string bytesToWrite;

            if (!request.binaryPayload.empty()) {
                if (kind == "text-document") {
                    beforeTextStorage = readProjectFileBytes(db, request.userId, loaded, relPath).value_or(std::string());
                    afterTextStorage = request.binaryPayload;
                    beforeTextForCoalesce = &beforeTextStorage;
                    afterTextForCoalesce = &afterTextStorage;
                }
                bytesToWrite = request.binaryPayload;
            } else if (nextDocJson) {
                if (kind == "text-document") {
                    beforeTextStorage = readProjectFileBytes(db, request.userId, loaded, relPath).value_or(std::string());
                    const Ordered parsed = Ordered::parse(*nextDocJson, nullptr, false);
                    if (!parsed.is_discarded() && parsed.is_object()) {
                        if (parsed.contains("content") && parsed["content"].is_string()) {
                            bytesToWrite = parsed["content"].get<std::string>();
                        } else if (parsed.contains("text") && parsed["text"].is_string()) {
                            bytesToWrite = parsed["text"].get<std::string>();
                        } else {
                            bytesToWrite = *nextDocJson;
                        }
                    } else {
                        bytesToWrite = *nextDocJson;
                    }
                    afterTextStorage = bytesToWrite;
                    beforeTextForCoalesce = &beforeTextStorage;
                    afterTextForCoalesce = &afterTextStorage;
                } else {
                    bytesToWrite = *nextDocJson;
                }
            } else if (payloadFormat == "patch") {
                if (kind == "text-document") {
                    beforeTextStorage = readProjectFileBytes(db, request.userId, loaded, relPath).value_or(std::string());
                    bytesToWrite = applyTextPatchPayload(beforeTextStorage, forwardPayload);
                    afterTextStorage = bytesToWrite;
                    beforeTextForCoalesce = &beforeTextStorage;
                    afterTextForCoalesce = &afterTextStorage;
                } else {
                    const Ordered currentDoc = documentPayloadOf(db, request.userId, loaded);
                    const Ordered patched = applyJsonPatchPayload(currentDoc, forwardPayload);
                    bytesToWrite = savejson::stringify(patched, 0);
                }
            } else {
                const auto blobHash = extractSnapshotBlobHash(forwardPayload);
                const fs::path blobBase = folder ? folder->folder : database.parent_path();
                if (!blobHash) {
                    throw store::refuse(ErrorCode::Validation, "commitPatch requires fileBytes, nextDocumentJson, or valid snapshot_ref hash");
                }
                const auto blobBytes = loadUndoBlob(blobBase, *blobHash);
                if (!blobBytes) {
                    throw store::refuse(ErrorCode::NotFound, "snapshot blob " + *blobHash + " not found");
                }
                bytesToWrite = *blobBytes;
            }

            const bool preservePriorBlob = (kind == "model3d" || kind == "game" || payloadFormat == "snapshot_ref");
            const bool storeNewBlob = (payloadFormat == "snapshot_ref");
            publishAuthoritativeFile(db, database, roots, request.userId, loaded, mutationId, bytesToWrite,
                                     preservePriorBlob, storeNewBlob, preparedFiles, std::move(stagedRegistry), hooks);
            updateAuthoritativeRow(db, loaded, request.userId, bytesToWrite, nextRev, nextUpdatedAt);
        } else {
            std::string serializedNext;
            if (nextDocJson) {
                const Ordered parsed = Ordered::parse(*nextDocJson, nullptr, false);
                if (parsed.is_discarded() || !parsed.is_object()) {
                    throw store::refuse(ErrorCode::Validation, "nextDocumentJson must be a valid JSON object");
                }
                serializedNext = savejson::stringify(parsed, 0);
            } else if (payloadFormat == "patch") {
                const Ordered currentDoc = documentPayloadOf(db, request.userId, loaded);
                const Ordered patched = applyJsonPatchPayload(currentDoc, forwardPayload);
                serializedNext = savejson::stringify(patched, 0);
            } else {
                throw store::refuse(ErrorCode::Validation, "commitPatch requires nextDocumentJson for snapshot_ref");
            }
            if (payloadFormat == "snapshot_ref") {
                const auto blobFolder = store::folderOf(db, request.userId, loaded.projectId);
                const fs::path blobBase = blobFolder ? blobFolder->folder : database.parent_path();
                const Ordered currentDoc = documentPayloadOf(db, request.userId, loaded);
                std::optional<savefiles::FolderLock> blobLock;
                if (blobFolder) {
                    blobLock.emplace(database, request.userId, blobFolder->projectId,
                                     std::chrono::steady_clock::now() + std::chrono::seconds(5));
                    if (!blobLock->held()) {
                        throw store::refuse(ErrorCode::Busy, "the project folder lock was not taken for undo blob write");
                    }
                }
                (void)storeUndoBlob(blobBase, savejson::stringify(currentDoc, 0));
                (void)storeUndoBlob(blobBase, serializedNext);
            }
            persistColumnDocumentRow(db, loaded, request.userId, serializedNext, nextRev, nextUpdatedAt, actorInstance);
        }

        const std::size_t deltaBytes = rawDeltaJson ? rawDeltaJson->size() : 0U;
        const bool deltaOmitted = rawDeltaJson.has_value() && deltaBytes > kMaxInlineDeltaBytes;
        const bool prunedUndo = pushUndoEntry(
            db, kind, loaded.id, request.userId, request.userId, actorInstance, mutationId,
            loaded.revision, nextRev, label, groupId, payloadFormat, forwardPayload, inversePayload, nextUpdatedAt,
            nullptr, nullptr, beforeTextForCoalesce, afterTextForCoalesce);
        appendRevisionDelta(db, kind, loaded.id, request.userId, loaded.revision, nextRev, "apply",
                            mutationId, actorInstance, rawDeltaJson, deltaOmitted, deltaBytes, nextUpdatedAt);

        const Json history = queryHistorySummary(db, kind, loaded.id);
        auto built = buildMutationReply(loaded, nextRev, nextUpdatedAt, mutationId, actorInstance,
                                        request.userId, rawDeltaJson, history, std::nullopt);
        recordLiveMutation(db, kind, loaded.id, mutationId, nextRev, nextUpdatedAt, loaded.schemaVersion,
                           requestHash, built.replayOutcome, nextUpdatedAt);

        if (preparedFiles) {
            // Also record file-journal mutation key so startup recovery can verify commit durability.
            Statement insFileMut(db, "INSERT OR IGNORE INTO document_mutations "
                                     "(id, kind, document_id, mutation_id, result_updated_at, schema_version, "
                                     "stripped_json, left_file_json, created_at) VALUES (?, ?, ?, ?, ?, 0, '{}', NULL, ?)");
            (void)insFileMut.text(transport::randomHex32())
                .text(std::string(kLiveFileMutationKind))
                .text(loaded.id)
                .text(mutationId)
                .text(nextUpdatedAt)
                .text(nextUpdatedAt)
                .done();
            preparedFiles->beforeCommit();
        }
        std::string payload = built.clientOutcome.dump();
        if (payload.size() > request.maxReplyBytes) {
            throw store::refuse(ErrorCode::TooLarge, "commitPatch reply exceeds payload limit", {{"limit", request.maxReplyBytes}});
        }
        if (!tx.commit()) {
            rollbackFilesSafely();
            throw store::refuse(ErrorCode::Internal, "documents.commitPatch commit failed: " + tx.commitError().message);
        }
        committed = true;
        if (preparedFiles) {
            try {
                (void)preparedFiles->afterDurableCommit(db, true);
            } catch (...) { // NOLINT(bugprone-empty-catch): commit is durable; cleanup is best-effort
            }
            preparedFiles.reset();
        }
        if (prunedUndo) {
            (void)sweepUnreferencedUndoBlobs(db, database, request.userId, loaded.projectId, false);
        }

        RowWriteOutcome out;
        out.result = "{}";
        out.payload = std::move(payload);
        out.events.push_back(std::move(built.event));
        if (isColumnBackedJsonKind(kind) && !savesql::textOf(loaded.row, "file_path").empty()) {
            out.dirtyJsonDoc = {loaded.kind, loaded.id};
        }
        return out;
    } catch (...) {
        rollbackFilesSafely();
        throw;
    }
}

RowWriteOutcome handleUndoOrRedo(sqlite3* db, const fs::path& database, const FolderRoots& roots,
                                 const WriteRequest& request, bool isUndo,
                                 filebatch::StagedRegistry stagedRegistry,
                                 std::shared_ptr<filebatch::Hooks> hooks) {
    const Json input = request.input.empty() ? Json::object() : Json::parse(request.input, nullptr, false);
    if (!input.is_object()) {
        throw store::refuse(ErrorCode::Validation, request.method + " input must be a JSON object");
    }
    const std::string_view kind = requireCanonicalKind(input);
    const std::string reqId = requireId(input);
    const std::string mutationId = requireMutationId(input);
    const std::int64_t expectedRevision = requireNonNegativeInt(input, "expectedRevision");
    const auto targetSeq = optionalNonNegativeInt(input, "targetSeq");
    const std::string targetMutationId = store::stringOf(input, "targetMutationId");
    if (!targetMutationId.empty() && !isLowerHex32(targetMutationId)) {
        throw store::refuse(ErrorCode::Validation, "targetMutationId must be 32 lowercase hex characters");
    }
    const bool allowCrossUserUndo = optionalBool(input, "allowCrossUserUndo", false);
    const std::string editingInstance = store::stringOf(input, "editingInstance");
    const std::string actorInstance = editingInstance.empty() ? request.defaultWriterInstance : editingInstance;

    const std::string direction = isUndo ? "undo" : "redo";
    Json hashFields = {
        {"method", direction},
        {"kind", std::string(kind)},
        {"id", reqId},
        {"targetSeq", targetSeq ? Json(*targetSeq) : Json(nullptr)},
        {"targetMutationId", targetMutationId.empty() ? Json(nullptr) : Json(targetMutationId)},
        {"allowCrossUserUndo", allowCrossUserUndo},
    };
    const std::string requestHash = computeRequestHash(hashFields);
    const store::Scope scope = store::Scope::of(input);

    std::optional<filebatch::PreparedBatch> preparedFiles;
    bool committed = false;
    auto rollbackFilesSafely = [&]() noexcept {
        if (committed || !preparedFiles) return;
        try {
            preparedFiles->rollbackApplied();
        } catch (...) { // NOLINT(bugprone-empty-catch): best-effort cleanup in error path
        }
        preparedFiles.reset();
    };

    try {
        savesql::Transaction tx(db);
        if (!tx.open()) throw store::refuse(ErrorCode::Busy, "the database is busy");

        const LoadedDoc loaded = loadOwnedScoped(db, request.userId, kind, reqId, scope);
        if (auto replayed = checkIdempotentMutation(db, kind, loaded.id, mutationId, requestHash)) {
            return std::move(*replayed);
        }
        if (loaded.revision != expectedRevision) {
            throw store::refuse(ErrorCode::Conflict,
                                "Expected revision " + std::to_string(expectedRevision) + ", current revision is " +
                                    std::to_string(loaded.revision),
                                {{"code", "revision_conflict"},
                                 {"conflictCode", "revision_conflict"},
                                 {"currentRevision", loaded.revision},
                                 {"currentUpdatedAt", loaded.updatedAt}});
        }

        const std::string selectSql =
            isUndo
                ? "SELECT id, seq, actor_user_id, mutation_id, payload_format, forward_payload, inverse_payload "
                  "FROM document_undo_entries WHERE kind = ? AND document_id = ? AND state = 'applied' ORDER BY seq DESC LIMIT 1"
                : "SELECT id, seq, actor_user_id, mutation_id, payload_format, forward_payload, inverse_payload "
                  "FROM document_undo_entries WHERE kind = ? AND document_id = ? AND state = 'undone' ORDER BY seq ASC LIMIT 1";
        Statement entryQ(db, selectSql);
        if (!entryQ.text(loaded.kind).text(loaded.id).row()) {
            store::requireOk(db, entryQ, direction + " entry lookup");
            if (targetSeq || !targetMutationId.empty()) {
                throw store::refuse(ErrorCode::Conflict,
                                    "No " + direction + " entry matches the requested target",
                                    {{"code", "undo_target_changed"},
                                     {"conflictCode", "undo_target_changed"},
                                     {"currentRevision", loaded.revision},
                                     {"currentUpdatedAt", loaded.updatedAt}});
            }
            throw store::refuse(ErrorCode::Validation, "Nothing to " + direction);
        }
        const Row entry = entryQ.all();
        const std::string entryId = savesql::textOf(entry, "id");
        const std::int64_t entrySeq = savesql::integerOf(entry, "seq");
        const std::string entryMutId = savesql::textOf(entry, "mutation_id");
        const std::string payloadFormat = savesql::textOf(entry, "payload_format");
        const std::string applyPayload = savesql::textOf(entry, isUndo ? "inverse_payload" : "forward_payload");

        if ((targetSeq && entrySeq != *targetSeq) || (!targetMutationId.empty() && entryMutId != targetMutationId)) {
            Json data = {
                {"code", "undo_target_changed"},
                {"conflictCode", "undo_target_changed"},
                {"currentRevision", loaded.revision},
                {"currentUpdatedAt", loaded.updatedAt},
                {"actualSeq", entrySeq},
            };
            if (!entryMutId.empty()) data["actualMutationId"] = entryMutId;
            if (targetSeq) data["expectedTargetSeq"] = *targetSeq;
            if (!targetMutationId.empty()) data["expectedTargetMutationId"] = targetMutationId;
            throw store::refuse(ErrorCode::Conflict, "Top " + direction + " entry changed before request landed", std::move(data));
        }

        const std::int64_t nextRev = loaded.revision + 1;
        const std::string nextUpdatedAt = store::nextIsoAfter(loaded.updatedAt);
        std::optional<std::string> emittedDelta;

        if (payloadFormat == "delta" && kind == "workflow") {
            const Ordered currentDoc = documentPayloadOf(db, request.userId, loaded);
            workflow_core core;
            const auto initRes = core.init(savejson::stringify(currentDoc, 0));
            if (!initRes.ok) {
                throw store::refuse(ErrorCode::Corrupt, "failed initializing workflow core: " + initRes.errorMessage);
            }
            const auto deltaRes = core.applyDelta(applyPayload);
            if (!deltaRes.ok) {
                throw store::refuse(ErrorCode::Validation,
                                    "failed applying workflow " + direction + " delta: " + deltaRes.errorMessage);
            }
            persistWorkflowRow(db, loaded.row, request.userId, loaded.id, deltaRes.document, nextRev, nextUpdatedAt, actorInstance);
            emittedDelta = applyPayload;
        } else if (payloadFormat == "delta" && kind == "script") {
            const Ordered currentDoc = documentPayloadOf(db, request.userId, loaded);
            const Ordered env = buildCoreEnvelope(loaded, currentDoc);
            script_core core;
            const auto initRes = core.init(savejson::stringify(env, 0));
            if (!initRes.ok) {
                throw store::refuse(ErrorCode::Corrupt, "failed initializing script core: " + initRes.errorMessage);
            }
            const auto deltaRes = core.applyDelta(applyPayload);
            if (!deltaRes.ok) {
                throw store::refuse(ErrorCode::Validation,
                                    "failed applying script " + direction + " delta: " + deltaRes.errorMessage);
            }
            persistScriptRow(db, loaded.row, request.userId, loaded.id, deltaRes.document, nextRev, nextUpdatedAt);
            emittedDelta = applyPayload;
        } else if (payloadFormat == "delta" && kind == "storyboard") {
            const Ordered currentDoc = documentPayloadOf(db, request.userId, loaded);
            const Ordered env = buildCoreEnvelope(loaded, currentDoc);
            storyboard_core core;
            const auto initRes = core.init(savejson::stringify(env, 0));
            if (!initRes.ok) {
                throw store::refuse(ErrorCode::Corrupt, "failed initializing storyboard core: " + initRes.errorMessage);
            }
            const auto deltaRes = core.applyDelta(applyPayload);
            if (!deltaRes.ok) {
                throw store::refuse(ErrorCode::Validation,
                                    "failed applying storyboard " + direction + " delta: " + deltaRes.errorMessage);
            }
            persistStoryboardRow(db, loaded.row, request.userId, loaded.id, deltaRes.document, nextRev, nextUpdatedAt);
            emittedDelta = applyPayload;
        } else if (payloadFormat == "delta" && kind == "timeline") {
            const Ordered currentDoc = documentPayloadOf(db, request.userId, loaded);
            timeline_core core;
            const auto initRes = core.init(savejson::stringify(currentDoc, 0));
            if (!initRes.ok) {
                throw store::refuse(ErrorCode::Corrupt, "failed initializing timeline core: " + initRes.errorMessage);
            }
            const auto deltaRes = core.applyDelta(applyPayload);
            if (!deltaRes.ok) {
                throw store::refuse(ErrorCode::Validation,
                                    "failed applying timeline " + direction + " delta: " + deltaRes.errorMessage);
            }
            persistTimelineRow(db, loaded.row, request.userId, loaded.id, deltaRes.document, nextRev, nextUpdatedAt, actorInstance);
            emittedDelta = applyPayload;
        } else if (payloadFormat == "delta" && nodetool::document_cores::extras::parseExtraDocumentKind(kind).has_value()) {
            const ExtraDocumentKind extraKind = *nodetool::document_cores::extras::parseExtraDocumentKind(kind);
            bool model3dFileIsJson = false;
            const std::string initJson = loadExtraCoreInitJson(db, request.userId, loaded, model3dFileIsJson);
            ExtraDocumentCore core(extraKind);
            const auto initRes = core.init(initJson);
            if (!initRes.ok) {
                mapExtraCoreFailure(initRes);
            }
            const auto deltaRes = core.applyDelta(applyPayload);
            if (!deltaRes.ok) {
                throw store::refuse(ErrorCode::Validation,
                                    "failed applying " + std::string(kind) + " " + direction + " delta: " + deltaRes.errorMessage,
                                    {{"code", deltaRes.errorCode}});
            }
            persistExtraCoreDocument(db, database, roots, request.userId, loaded, mutationId, actorInstance,
                                     extraKind, deltaRes.document, model3dFileIsJson, nextRev, nextUpdatedAt,
                                     preparedFiles, std::move(stagedRegistry), hooks);
            emittedDelta = applyPayload;
        } else if (payloadFormat == "patch") {
            if (isFileAuthoritativeKind(kind)) {
                const std::string relPath = fileRelPathForAuthoritative(kind, loaded.row);
                std::string bytesToWrite;
                if (kind == "text-document") {
                    const std::string currentText = readProjectFileBytes(db, request.userId, loaded, relPath).value_or(std::string());
                    bytesToWrite = applyTextPatchPayload(currentText, applyPayload);
                } else {
                    const Ordered currentDoc = documentPayloadOf(db, request.userId, loaded);
                    const Ordered patched = applyJsonPatchPayload(currentDoc, applyPayload);
                    bytesToWrite = savejson::stringify(patched, 0);
                }
                const bool preservePriorBlob = (kind == "model3d" || kind == "game");
                publishAuthoritativeFile(db, database, roots, request.userId, loaded, mutationId, bytesToWrite,
                                         preservePriorBlob, false, preparedFiles, std::move(stagedRegistry), hooks);
                updateAuthoritativeRow(db, loaded, request.userId, bytesToWrite, nextRev, nextUpdatedAt);
                emittedDelta = Json{{"kind", loaded.kind}, {"payloadFormat", "patch"}, {"patch", applyPayload}}.dump();
            } else {
                const Ordered currentDoc = documentPayloadOf(db, request.userId, loaded);
                const Ordered nextDoc = applyJsonPatchPayload(currentDoc, applyPayload);
                const std::string serialized = savejson::stringify(nextDoc, 0);
                persistColumnDocumentRow(db, loaded, request.userId, serialized, nextRev, nextUpdatedAt, actorInstance);
                const Json parsedPatch = Json::parse(applyPayload, nullptr, false);
                if (parsedPatch.is_array()) {
                    emittedDelta = Json{{"kind", loaded.kind}, {"payloadFormat", "patch"}, {"ops", parsedPatch}}.dump();
                } else {
                    emittedDelta = Json{{"kind", loaded.kind}, {"payloadFormat", "patch"}, {"patch", applyPayload}}.dump();
                }
            }
        } else if (payloadFormat == "snapshot_ref") {
            const auto blobHash = extractSnapshotBlobHash(applyPayload);
            if (!blobHash) {
                throw store::refuse(ErrorCode::Validation, "snapshot_ref payload must carry a 64-hex sha256 blob hash");
            }
            const auto folder = resolveDocumentFolder(db, request.userId, loaded);
            const fs::path blobBase = folder ? folder->folder : database.parent_path();
            const auto blobBytes = loadUndoBlob(blobBase, *blobHash);
            if (!blobBytes) {
                throw store::refuse(ErrorCode::NotFound, "undo snapshot blob " + *blobHash + " not found");
            }
            if (isFileAuthoritativeKind(kind)) {
                publishAuthoritativeFile(db, database, roots, request.userId, loaded, mutationId, *blobBytes,
                                         /*preservePriorBlob=*/true, /*storeNewBlob=*/false,
                                         preparedFiles, std::move(stagedRegistry), hooks);
                updateAuthoritativeRow(db, loaded, request.userId, *blobBytes, nextRev, nextUpdatedAt);
            } else {
                const Ordered restored = Ordered::parse(*blobBytes, nullptr, false);
                if (restored.is_discarded() || !restored.is_object()) {
                    throw store::refuse(ErrorCode::Corrupt, "undo snapshot blob is not valid JSON");
                }
                persistColumnDocumentRow(db, loaded, request.userId, savejson::stringify(restored, 0), nextRev, nextUpdatedAt, actorInstance);
            }
            emittedDelta = Json{{"kind", loaded.kind}, {"payloadFormat", "snapshot_ref"}, {"sha256", *blobHash}}.dump();
        } else {
            throw store::refuse(ErrorCode::Unsupported, "unsupported undo payload_format: " + payloadFormat);
        }

        // Flip undo entry state in place ('applied' <-> 'undone').
        {
            Statement flip(db, "UPDATE document_undo_entries SET state = ? WHERE id = ?");
            if (!flip.text(isUndo ? "undone" : "applied").text(entryId).done()) {
                throw store::refuse(ErrorCode::Internal, std::string("failed flipping undo entry state: ") + sqlite3_errmsg(db));
            }
        }

        const std::size_t deltaBytes = emittedDelta ? emittedDelta->size() : 0U;
        const bool deltaOmitted = emittedDelta.has_value() && deltaBytes > kMaxInlineDeltaBytes;
        appendRevisionDelta(db, kind, loaded.id, request.userId, loaded.revision, nextRev, direction,
                            mutationId, actorInstance, emittedDelta, deltaOmitted, deltaBytes, nextUpdatedAt);

        const Json history = queryHistorySummary(db, kind, loaded.id);
        auto built = buildMutationReply(loaded, nextRev, nextUpdatedAt, mutationId, actorInstance,
                                        request.userId, emittedDelta, history, std::nullopt);
        recordLiveMutation(db, kind, loaded.id, mutationId, nextRev, nextUpdatedAt, loaded.schemaVersion,
                           requestHash, built.replayOutcome, nextUpdatedAt);

        if (preparedFiles) {
            Statement insFileMut(db, "INSERT OR IGNORE INTO document_mutations "
                                     "(id, kind, document_id, mutation_id, result_updated_at, schema_version, "
                                     "stripped_json, left_file_json, created_at) VALUES (?, ?, ?, ?, ?, 0, '{}', NULL, ?)");
            (void)insFileMut.text(transport::randomHex32())
                .text(std::string(kLiveFileMutationKind))
                .text(loaded.id)
                .text(mutationId)
                .text(nextUpdatedAt)
                .text(nextUpdatedAt)
                .done();
            preparedFiles->beforeCommit();
        }

        std::string payload = built.clientOutcome.dump();
        if (payload.size() > request.maxReplyBytes) {
            throw store::refuse(ErrorCode::TooLarge, direction + " reply exceeds payload limit", {{"limit", request.maxReplyBytes}});
        }
        if (!tx.commit()) {
            rollbackFilesSafely();
            throw store::refuse(ErrorCode::Internal, "documents." + direction + " commit failed: " + tx.commitError().message);
        }
        committed = true;
        if (preparedFiles) {
            try {
                (void)preparedFiles->afterDurableCommit(db, true);
            } catch (...) { // NOLINT(bugprone-empty-catch): commit is durable; cleanup is best-effort
            }
            preparedFiles.reset();
        }

        RowWriteOutcome out;
        out.result = "{}";
        out.payload = std::move(payload);
        out.events.push_back(std::move(built.event));
        if (isColumnBackedJsonKind(kind) && !savesql::textOf(loaded.row, "file_path").empty()) {
            out.dirtyJsonDoc = {loaded.kind, loaded.id};
        }
        return out;
    } catch (...) {
        rollbackFilesSafely();
        throw;
    }
}

RowWriteOutcome handleCheckpoint(sqlite3* db, const fs::path& database, const DescriptorRegistry& registry,
                                 const FolderRoots& roots, const WriteRequest& request,
                                 filebatch::StagedRegistry stagedRegistry,
                                 std::shared_ptr<filebatch::Hooks> hooks) {
    const Json input = request.input.empty() ? Json::object() : Json::parse(request.input, nullptr, false);
    if (!input.is_object()) {
        throw store::refuse(ErrorCode::Validation, "documents.checkpoint input must be a JSON object");
    }
    const std::string_view kind = requireCanonicalKind(input);
    const std::string reqId = requireId(input);
    const auto expectedRevision = optionalNonNegativeInt(input, "expectedRevision");
    const std::string name = store::stringOf(input, "name");
    std::string saveType = store::stringOf(input, "saveType");
    if (saveType.empty()) saveType = "checkpoint";
    if (saveType != "autosave" && saveType != "manual" && saveType != "checkpoint") {
        throw store::refuse(ErrorCode::Validation, "saveType must be autosave, manual, or checkpoint");
    }
    const std::string materializedFileHash = store::stringOf(input, "materializedFileHash");
    const store::Scope scope = store::Scope::of(input);

    std::optional<filebatch::PreparedBatch> preparedFiles;
    bool committed = false;
    auto rollbackFilesSafely = [&]() noexcept {
        if (committed || !preparedFiles) return;
        try {
            preparedFiles->rollbackApplied();
        } catch (...) { // NOLINT(bugprone-empty-catch): best-effort cleanup in error path
        }
        preparedFiles.reset();
    };

    try {
        savesql::Transaction tx(db);
        if (!tx.open()) throw store::refuse(ErrorCode::Busy, "the database is busy");

        const LoadedDoc loaded = loadOwnedScoped(db, request.userId, kind, reqId, scope);
        if (expectedRevision && loaded.revision != *expectedRevision) {
            throw store::refuse(ErrorCode::Conflict,
                                "Checkpoint expected revision " + std::to_string(*expectedRevision) +
                                    ", current revision is " + std::to_string(loaded.revision),
                                {{"code", "revision_conflict"},
                                 {"conflictCode", "revision_conflict"},
                                 {"currentRevision", loaded.revision},
                                 {"currentUpdatedAt", loaded.updatedAt}});
        }

        const std::string nowIso = store::nowIso();
        std::optional<std::string> committedFileHash;
        bool flushedJsonFile = false;

        // 1. Synchronously flush project-folder file via PreparedBatch under FolderLock.
        if (isColumnBackedJsonKind(kind)) {
            const std::string filePath = savesql::textOf(loaded.row, "file_path");
            const auto folder = store::folderOf(db, request.userId, loaded.projectId);
            if (!filePath.empty() && folder) {
                const fs::path target = folder->folder / wire::pathFromUtf8(filePath);
                if (!store::insideFolder(folder->folder, target)) {
                    throw store::refuse(ErrorCode::Validation, "file_path escapes project folder");
                }
                const std::string fileText = serializeProjectJsonFile(kind, loaded.row);
                const std::string hash = wire::sha256Hex(fileText);
                const std::string currentHash = savesql::textOf(loaded.row, "file_hash");
                if (currentHash != hash || !fs::exists(target)) {
                    TempStagedFile staged = stageBytesInFolder(folder->folder, fileText);
                    filebatch::FileOp fop;
                    fop.kind = filebatch::FileOp::Kind::Publish;
                    fop.path = target;
                    fop.staged = wire::pathUtf8(staged.path);
                    const std::string mutId = transport::randomHex32();
                    auto prepared = filebatch::PreparedBatch::prepare(
                        db, database, std::string(kLiveFileMutationKind), loaded.id, mutId, {fop}, roots,
                        request.userId, std::move(stagedRegistry), hooks);
                    if (auto* err = std::get_if<wire::WireError>(&prepared)) throw Refusal(std::move(*err));
                    preparedFiles.emplace(std::get<filebatch::PreparedBatch>(std::move(prepared)));
                    if (auto applyErr = preparedFiles->apply()) {
                        preparedFiles.reset();
                        throw Refusal(std::move(*applyErr));
                    }
                    Statement insMut(db, "INSERT OR IGNORE INTO document_mutations "
                                         "(id, kind, document_id, mutation_id, result_updated_at, schema_version, "
                                         "stripped_json, left_file_json, created_at) VALUES (?, ?, ?, ?, ?, 0, '{}', NULL, ?)");
                    (void)insMut.text(transport::randomHex32())
                        .text(std::string(kLiveFileMutationKind))
                        .text(loaded.id)
                        .text(mutId)
                        .text(nowIso)
                        .text(nowIso)
                        .done();
                }
                Statement updHash(db, "UPDATE " + loaded.table + " SET file_hash = ?, file_error = NULL WHERE id = ? AND user_id = ?");
                if (!updHash.text(hash).text(loaded.id).text(request.userId).done()) {
                    throw store::refuse(ErrorCode::Internal, std::string("failed updating file_hash: ") + sqlite3_errmsg(db));
                }
                committedFileHash = hash;
                flushedJsonFile = true;
            }
        } else if (kind == "image_document" && !request.binaryPayload.empty()) {
            const std::string filePath = savesql::textOf(loaded.row, "file_path");
            const auto folder = store::folderOf(db, request.userId, loaded.projectId);
            const std::string computedHash = wire::sha256Hex(request.binaryPayload);
            if (!materializedFileHash.empty() && materializedFileHash != computedHash) {
                throw store::refuse(ErrorCode::Validation, "materializedFileHash does not match materializedFileBytes");
            }
            if (!filePath.empty() && folder) {
                const fs::path target = folder->folder / wire::pathFromUtf8(filePath);
                if (!store::insideFolder(folder->folder, target)) {
                    throw store::refuse(ErrorCode::Validation, "file_path escapes project folder");
                }
                TempStagedFile staged = stageBytesInFolder(folder->folder, request.binaryPayload);
                filebatch::FileOp fop;
                fop.kind = filebatch::FileOp::Kind::Publish;
                fop.path = target;
                fop.staged = wire::pathUtf8(staged.path);
                const std::string mutId = transport::randomHex32();
                auto prepared = filebatch::PreparedBatch::prepare(
                    db, database, std::string(kLiveFileMutationKind), loaded.id, mutId, {fop}, roots,
                    request.userId, std::move(stagedRegistry), hooks);
                if (auto* err = std::get_if<wire::WireError>(&prepared)) throw Refusal(std::move(*err));
                preparedFiles.emplace(std::get<filebatch::PreparedBatch>(std::move(prepared)));
                if (auto applyErr = preparedFiles->apply()) {
                    preparedFiles.reset();
                    throw Refusal(std::move(*applyErr));
                }
                Statement insMut(db, "INSERT OR IGNORE INTO document_mutations "
                                     "(id, kind, document_id, mutation_id, result_updated_at, schema_version, "
                                     "stripped_json, left_file_json, created_at) VALUES (?, ?, ?, ?, ?, 0, '{}', NULL, ?)");
                (void)insMut.text(transport::randomHex32())
                    .text(std::string(kLiveFileMutationKind))
                    .text(loaded.id)
                    .text(mutId)
                    .text(nowIso)
                    .text(nowIso)
                    .done();
                Statement updHash(db, "UPDATE image_documents SET file_hash = ?, file_error = NULL WHERE id = ? AND user_id = ?");
                if (!updHash.text(computedHash).text(loaded.id).text(request.userId).done()) {
                    throw store::refuse(ErrorCode::Internal, std::string("failed updating image_document file_hash: ") + sqlite3_errmsg(db));
                }
                committedFileHash = computedHash;
            }
        }

        // 2. Insert a draft version row ONLY for the 5 draft-versioned kinds (NEVER application_versions).
        std::optional<std::string> versionId;
        if (isDraftVersionedKind(kind)) {
            if (kind == "text-document") {
                std::int64_t nextVer = 1;
                {
                    Statement maxQ(db, "SELECT COALESCE(MAX(version), 0) + 1 AS next FROM text_document_versions WHERE asset_id = ?");
                    if (maxQ.text(loaded.id).row()) nextVer = savesql::integerOf(maxQ.all(), "next");
                    store::requireOk(db, maxQ, "text_document_versions max lookup");
                }
                const std::string relPath = fileRelPathForAuthoritative(kind, loaded.row);
                const std::string content = readProjectFileBytes(db, request.userId, loaded, relPath).value_or(std::string());
                const std::string contentHash = wire::sha256Hex(content);
                const std::string verId = transport::randomHex32();
                Statement ins(db, "INSERT INTO text_document_versions "
                                  "(id, asset_id, user_id, name, version, save_type, content, content_hash, created_at) "
                                  "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)");
                ins.text(verId).text(loaded.id).text(request.userId);
                if (name.empty()) ins.cell(nullptr);
                else ins.text(name);
                ins.integer(nextVer).text(saveType).text(content).text(contentHash).text(nowIso);
                if (!ins.done()) {
                    throw store::refuse(ErrorCode::Internal, std::string("failed inserting text_document_version: ") + sqlite3_errmsg(db));
                }
                versionId = verId;
            } else if (const TableDescriptor* desc = registry.findByKind(kind); desc != nullptr && desc->versions.has_value()) {
                const VersionPolicy& vp = *desc->versions;
                std::int64_t nextVer = 1;
                {
                    Statement maxQ(db, "SELECT COALESCE(MAX(version), 0) + 1 AS next FROM " + vp.table +
                                           " WHERE " + vp.foreignKey + " = ?");
                    if (maxQ.text(loaded.id).row()) nextVer = savesql::integerOf(maxQ.all(), "next");
                    store::requireOk(db, maxQ, vp.table + " max lookup");
                }
                const std::string verId = transport::randomHex32();
                std::vector<std::pair<std::string, Cell>> cols;
                cols.emplace_back("id", Cell(verId));
                cols.emplace_back(vp.foreignKey, Cell(loaded.id));
                cols.emplace_back("user_id", Cell(request.userId));
                cols.emplace_back("version", Cell(nextVer));
                cols.emplace_back("save_type", Cell(saveType));
                cols.emplace_back("created_at", Cell(nowIso));
                if (!name.empty()) {
                    cols.emplace_back("name", Cell(name));
                }
                for (const std::string& copyCol : vp.copyColumns) {
                    if (copyCol == "name" && !name.empty()) continue;
                    cols.emplace_back(copyCol, savesql::cellOf(loaded.row, copyCol));
                }
                std::string colNames;
                std::string marks;
                for (const auto& [cn, _] : cols) {
                    colNames += (colNames.empty() ? "" : ", ") + cn;
                    marks += marks.empty() ? "?" : ", ?";
                }
                Statement ins(db, "INSERT INTO " + vp.table + " (" + colNames + ") VALUES (" + marks + ")");
                for (const auto& [_, cell] : cols) ins.cell(cell);
                if (!ins.done()) {
                    throw store::refuse(ErrorCode::Internal, std::string("failed inserting draft version: ") + sqlite3_errmsg(db));
                }
                if (saveType == "autosave" && vp.maxKeep > 0) {
                    Statement prune(db, "DELETE FROM " + vp.table + " WHERE " + vp.foreignKey +
                                            " = ? AND save_type = 'autosave' AND id NOT IN (SELECT id FROM " + vp.table +
                                            " WHERE " + vp.foreignKey + " = ? AND save_type = 'autosave' ORDER BY version DESC LIMIT ?)");
                    (void)prune.text(loaded.id).text(loaded.id).integer(static_cast<std::int64_t>(vp.maxKeep)).done();
                }
                versionId = verId;
            }
        }

        if (preparedFiles) preparedFiles->beforeCommit();
        if (!tx.commit()) {
            rollbackFilesSafely();
            throw store::refuse(ErrorCode::Internal, "documents.checkpoint commit failed: " + tx.commitError().message);
        }
        committed = true;
        if (preparedFiles) {
            try {
                (void)preparedFiles->afterDurableCommit(db, true);
            } catch (...) { // NOLINT(bugprone-empty-catch): commit is durable; cleanup is best-effort
            }
        }

        Json outcome = {
            {"kind", loaded.kind},
            {"id", loaded.id},
            {"revision", loaded.revision},
            {"updatedAt", loaded.updatedAt},
        };
        if (committedFileHash) outcome["fileHash"] = *committedFileHash;
        if (versionId) outcome["versionId"] = *versionId;

        RowWriteOutcome out;
        out.result = "{}";
        out.payload = outcome.dump();
        if (flushedJsonFile) out.flushedJsonDoc = {loaded.kind, loaded.id};
        return out;
    } catch (...) {
        rollbackFilesSafely();
        throw;
    }
}

} // namespace

std::optional<std::string_view> normalizeKind(std::string_view kind) noexcept {
    static constexpr std::array<std::string_view, 10> kCanonical{
        "workflow", "timeline", "script", "storyboard", "image_document",
        "application", "jsscript", "game", "model3d", "text-document"};
    if (kind == "sketch") return std::string_view("image_document");
    for (const std::string_view canonical : kCanonical) {
        if (kind == canonical) return canonical;
    }
    return std::nullopt;
}

bool isLiveDocumentKind(std::string_view kind) noexcept { return normalizeKind(kind).has_value(); }

bool isColumnBackedJsonKind(std::string_view canonicalKind) noexcept {
    return canonicalKind == "workflow" || canonicalKind == "timeline" || canonicalKind == "script" ||
           canonicalKind == "storyboard" || canonicalKind == "application" || canonicalKind == "jsscript";
}

bool isFileAuthoritativeKind(std::string_view canonicalKind) noexcept {
    return canonicalKind == "game" || canonicalKind == "model3d" || canonicalKind == "text-document";
}

bool isDraftVersionedKind(std::string_view canonicalKind) noexcept {
    // application_versions stores immutable published releases only (D1 §3).
    return canonicalKind == "workflow" || canonicalKind == "timeline" || canonicalKind == "image_document" ||
           canonicalKind == "jsscript" || canonicalKind == "text-document";
}

bool servesRead(std::string_view method) noexcept {
    return method == "documents.getSnapshot" || method == "documents.getDeltasSince" || method == "documents.uiHint";
}

bool servesWrite(std::string_view method) noexcept {
    return method == "documents.applyOp" || method == "documents.applyBatch" || method == "documents.commitPatch" ||
           method == "documents.undo" || method == "documents.redo" || method == "documents.checkpoint";
}

ReadOutcome runRead(sqlite3* db, const ReadRequest& request, const DescriptorRegistry* /*registry*/) {
    try {
        if (request.procedure == "documents.getSnapshot") return handleGetSnapshot(db, request);
        if (request.procedure == "documents.getDeltasSince") return handleGetDeltasSince(db, request);
        if (request.procedure == "documents.uiHint") return handleUiHintRead(db, request);
        return {wire::WireError::make(ErrorCode::Unsupported, "unknown live read " + request.procedure), {}, {}, {}};
    } catch (Refusal& refusal) {
        return {std::move(refusal.error), {}, {}, {}};
    } catch (const Json::exception& error) {
        return {wire::WireError::make(ErrorCode::Internal, std::string("live document read failed: ") + error.what()), {}, {}, {}};
    } catch (const std::exception& error) {
        return {wire::WireError::make(ErrorCode::Internal, std::string("live document read failed: ") + error.what()), {}, {}, {}};
    } catch (...) {
        return {wire::WireError::make(ErrorCode::Internal, "live document read failed with an unknown exception"), {}, {}, {}};
    }
}

RowWriteOutcome runWrite(sqlite3* db, const fs::path& database, const DescriptorRegistry& registry,
                         const FolderRoots& roots, const WriteRequest& request,
                         filebatch::StagedRegistry stagedRegistry,
                         std::shared_ptr<filebatch::Hooks> hooks) {
    try {
        if (request.method == "documents.applyOp") {
            return handleApplyOpOrBatch(db, database, roots, request, false, std::move(stagedRegistry), std::move(hooks));
        }
        if (request.method == "documents.applyBatch") {
            return handleApplyOpOrBatch(db, database, roots, request, true, std::move(stagedRegistry), std::move(hooks));
        }
        if (request.method == "documents.commitPatch") {
            return handleCommitPatch(db, database, roots, request, std::move(stagedRegistry), std::move(hooks));
        }
        if (request.method == "documents.undo") {
            return handleUndoOrRedo(db, database, roots, request, true, std::move(stagedRegistry), std::move(hooks));
        }
        if (request.method == "documents.redo") {
            return handleUndoOrRedo(db, database, roots, request, false, std::move(stagedRegistry), std::move(hooks));
        }
        if (request.method == "documents.checkpoint") {
            return handleCheckpoint(db, database, registry, roots, request, std::move(stagedRegistry), std::move(hooks));
        }
        RowWriteOutcome out;
        out.error = wire::WireError::make(ErrorCode::Unsupported, "unknown live document write " + request.method);
        return out;
    } catch (Refusal& refusal) {
        if (sqlite3_get_autocommit(db) == 0) (void)savesql::exec(db, "ROLLBACK");
        RowWriteOutcome out;
        out.error = std::move(refusal.error);
        return out;
    } catch (const Json::exception& error) {
        if (sqlite3_get_autocommit(db) == 0) (void)savesql::exec(db, "ROLLBACK");
        RowWriteOutcome out;
        out.error = wire::WireError::make(ErrorCode::Internal, std::string(request.method) + " failed: " + error.what());
        return out;
    } catch (const std::exception& error) {
        if (sqlite3_get_autocommit(db) == 0) (void)savesql::exec(db, "ROLLBACK");
        RowWriteOutcome out;
        out.error = wire::WireError::make(ErrorCode::Internal, std::string(request.method) + " failed: " + error.what());
        return out;
    } catch (...) {
        if (sqlite3_get_autocommit(db) == 0) (void)savesql::exec(db, "ROLLBACK");
        RowWriteOutcome out;
        out.error = wire::WireError::make(ErrorCode::Internal, request.method + " failed with an unknown exception");
        return out;
    }
}

std::optional<std::string> flushDirtyJsonRow(sqlite3* db, const fs::path& database, const FolderRoots& roots,
                                             const std::string& userId, std::string_view canonicalKind,
                                             const std::string& id, filebatch::StagedRegistry stagedRegistry,
                                             std::shared_ptr<filebatch::Hooks> hooks) {
    if (!isColumnBackedJsonKind(canonicalKind)) return std::nullopt;
    const std::string table(tableFor(canonicalKind));
    if (table.empty()) return std::nullopt;

    std::optional<filebatch::PreparedBatch> preparedFiles;
    bool committed = false;
    auto rollbackFilesSafely = [&]() noexcept {
        if (committed || !preparedFiles) return;
        try {
            preparedFiles->rollbackApplied();
        } catch (...) { // NOLINT(bugprone-empty-catch): best-effort cleanup
        }
        preparedFiles.reset();
    };

    try {
        savesql::Transaction tx(db);
        if (!tx.open()) return "database busy flushing dirty row";

        Statement q(db, "SELECT * FROM " + table + " WHERE id = ? AND user_id = ? AND file_path IS NOT NULL AND file_hash IS NULL LIMIT 1");
        if (!q.text(id).text(userId).row()) {
            return std::nullopt; // Already flushed or deleted.
        }
        const Row row = q.all();
        const std::string filePath = savesql::textOf(row, "file_path");
        const std::string projectId = store::answeredProject(userId, savesql::textOf(row, "project_id"));
        const auto folder = store::folderOf(db, userId, projectId);
        if (filePath.empty() || !folder) return std::nullopt;

        const fs::path target = folder->folder / wire::pathFromUtf8(filePath);
        if (!store::insideFolder(folder->folder, target)) {
            return "file_path escapes project folder for " + std::string(canonicalKind) + " " + id;
        }

        const std::string fileText = serializeProjectJsonFile(canonicalKind, row);
        const std::string hash = wire::sha256Hex(fileText);
        TempStagedFile staged = stageBytesInFolder(folder->folder, fileText);

        filebatch::FileOp fop;
        fop.kind = filebatch::FileOp::Kind::Publish;
        fop.path = target;
        fop.staged = wire::pathUtf8(staged.path);

        const std::string mutId = transport::randomHex32();
        auto prepared = filebatch::PreparedBatch::prepare(
            db, database, std::string(kLiveFileMutationKind), id, mutId, {fop}, roots,
            userId, std::move(stagedRegistry), hooks);
        if (auto* err = std::get_if<wire::WireError>(&prepared)) {
            return err->message;
        }
        preparedFiles.emplace(std::get<filebatch::PreparedBatch>(std::move(prepared)));
        if (auto applyErr = preparedFiles->apply()) {
            preparedFiles.reset();
            return applyErr->message;
        }

        const std::string nowIso = store::nowIso();
        Statement insMut(db, "INSERT OR IGNORE INTO document_mutations "
                             "(id, kind, document_id, mutation_id, result_updated_at, schema_version, "
                             "stripped_json, left_file_json, created_at) VALUES (?, ?, ?, ?, ?, 0, '{}', NULL, ?)");
        (void)insMut.text(transport::randomHex32())
            .text(std::string(kLiveFileMutationKind))
            .text(id)
            .text(mutId)
            .text(nowIso)
            .text(nowIso)
            .done();

        Statement upd(db, "UPDATE " + table + " SET file_hash = ?, file_error = NULL WHERE id = ? AND user_id = ? AND file_hash IS NULL");
        if (!upd.text(hash).text(id).text(userId).done()) {
            rollbackFilesSafely();
            return std::string("failed updating file_hash: ") + sqlite3_errmsg(db);
        }

        preparedFiles->beforeCommit();
        if (!tx.commit()) {
            rollbackFilesSafely();
            return "dirty row flush commit failed: " + tx.commitError().message;
        }
        committed = true;
        try {
            (void)preparedFiles->afterDurableCommit(db, true);
        } catch (...) { // NOLINT(bugprone-empty-catch): commit is durable; cleanup is best-effort
        }
        return std::nullopt;
    } catch (const std::exception& error) {
        rollbackFilesSafely();
        if (!committed && sqlite3_get_autocommit(db) == 0) (void)savesql::exec(db, "ROLLBACK");
        return std::string(error.what());
    } catch (...) {
        rollbackFilesSafely();
        if (!committed && sqlite3_get_autocommit(db) == 0) (void)savesql::exec(db, "ROLLBACK");
        return "unknown error flushing dirty row";
    }
}

std::size_t flushAllDirtyJsonRows(sqlite3* db, const fs::path& database, const FolderRoots& roots,
                                  filebatch::StagedRegistry stagedRegistry,
                                  std::shared_ptr<filebatch::Hooks> hooks,
                                  std::vector<std::string>* warnings) {
    static constexpr std::array<std::string_view, 6> kJsonKinds{
        "workflow", "timeline", "script", "storyboard", "application", "jsscript"};
    std::size_t flushed = 0;
    for (const std::string_view kind : kJsonKinds) {
        const std::string table(tableFor(kind));
        std::vector<std::pair<std::string, std::string>> dirty;
        {
            Statement q(db, "SELECT id, user_id FROM " + table + " WHERE file_path IS NOT NULL AND file_hash IS NULL");
            while (q.row()) {
                const Row r = q.all();
                dirty.emplace_back(savesql::textOf(r, "id"), savesql::textOf(r, "user_id"));
            }
        }
        for (const auto& [docId, userId] : dirty) {
            if (auto err = flushDirtyJsonRow(db, database, roots, userId, kind, docId, stagedRegistry, hooks)) {
                if (warnings != nullptr) {
                    warnings->push_back(std::string(kind) + ":" + docId + ": " + *err);
                }
            } else {
                ++flushed;
            }
        }
    }
    return flushed;
}

std::size_t recoverDirtyJsonRowsOnStartup(const fs::path& database, const FolderRoots& roots,
                                          filebatch::StagedRegistry stagedRegistry,
                                          std::shared_ptr<filebatch::Hooks> hooks,
                                          std::vector<std::string>* warnings) {
    std::string err;
    store::Db db = store::openDb(database, false, &err);
    if (!db) {
        if (warnings != nullptr) warnings->push_back("startup dirty recovery could not open database: " + err);
        return 0;
    }
    return flushAllDirtyJsonRows(db.get(), database, roots, std::move(stagedRegistry), std::move(hooks), warnings);
}

void appendLegacyRevisionDelta(sqlite3* db, std::string_view canonicalKind, const std::string& documentId,
                               const std::string& userId, std::int64_t baseRevision, std::int64_t newRevision,
                               const std::string& mutationId, const std::string& actorInstance,
                               const std::string& createdAt) {
    appendRevisionDelta(db, canonicalKind, documentId, userId, baseRevision, newRevision, "legacy_save",
                        mutationId, actorInstance, std::nullopt, true, 0, createdAt);
}

std::size_t sweepUnreferencedUndoBlobsForProjects(sqlite3* db, const fs::path& database,
                                                  const std::string& userId,
                                                  const std::set<std::string>& projectIds,
                                                  const std::set<std::string>& alreadyLockedProjects) {
    if (projectIds.empty()) return 0;

    struct TargetDir {
        std::string lockProjectId;
        fs::path dir;
    };
    std::vector<TargetDir> targets;
    std::unordered_set<std::string> seenDirs;

    for (const std::string& projId : projectIds) {
        const auto folder = store::folderOf(db, userId, projId);
        const fs::path dir = undoBlobDir(folder ? folder->folder : database.parent_path());
        const std::string key = wire::pathUtf8(dir.lexically_normal());
        if (!seenDirs.insert(key).second) continue;
        if (!dirHasCandidateUndoBlobs(dir)) continue;
        targets.push_back({folder ? folder->projectId : std::string(), dir});
    }
    if (targets.empty()) return 0;

    std::size_t sweptTotal = 0;
    for (const TargetDir& target : targets) {
        std::optional<savefiles::FolderLock> lock;
        if (!target.lockProjectId.empty() && !alreadyLockedProjects.contains(target.lockProjectId)) {
            lock.emplace(database, userId, target.lockProjectId,
                         std::chrono::steady_clock::now() + std::chrono::seconds(5));
            if (!lock->held()) continue;
        }
        if (!dirHasCandidateUndoBlobs(target.dir)) continue;

        const std::unordered_set<std::string> liveHashes = collectLiveUndoBlobHashes(db);
        std::error_code ec;
        for (auto it = fs::directory_iterator(target.dir, ec); !ec && it != fs::directory_iterator(); it.increment(ec)) {
            std::error_code stEc;
            const auto st = fs::symlink_status(it->path(), stEc);
            if (stEc || !fs::is_regular_file(st)) continue;
            const std::string name = wire::pathUtf8(it->path().filename());
            if (!isLowerHex64(name)) continue;
            if (liveHashes.contains(name)) continue;
            std::error_code rmEc;
            if (fs::remove(it->path(), rmEc) && !rmEc) {
                ++sweptTotal;
            }
        }
    }
    return sweptTotal;
}

std::size_t sweepUnreferencedUndoBlobs(sqlite3* db, const fs::path& database,
                                       const std::string& userId, const std::string& projectId,
                                       bool folderLockAlreadyHeld) {
    std::set<std::string> alreadyLocked;
    if (folderLockAlreadyHeld) {
        if (const auto folder = store::folderOf(db, userId, projectId)) {
            alreadyLocked.insert(folder->projectId);
        } else {
            alreadyLocked.insert(projectId);
        }
    }
    return sweepUnreferencedUndoBlobsForProjects(db, database, userId, {projectId}, alreadyLocked);
}

} // namespace nodetool::daemon::server::documentlive
