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

constexpr std::int64_t kTextAutosaveMaxKeep = 20;

bool isLowerHex32(std::string_view s) noexcept {
    return s.size() == 32 && std::all_of(s.begin(), s.end(), [](char c) {
        return (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f');
    });
}

// CPP-169: truncate at a UTF-8 codepoint boundary without splitting multibyte sequences.
std::string truncateUtf8(std::string_view input, std::size_t maxBytes) {
    const std::string clean = savejson::sanitizeUtf8(input);
    if (clean.size() <= maxBytes) return clean;
    std::size_t end = maxBytes;
    while (end > 0 && (static_cast<unsigned char>(clean[end]) & 0xC0U) == 0x80U) {
        --end;
    }
    if (end > 0) {
        const unsigned char lead = static_cast<unsigned char>(clean[end - 1]);
        if ((lead & 0xE0U) == 0xC0U && end + 1 > maxBytes) --end;
        else if ((lead & 0xF0U) == 0xE0U && end + 2 > maxBytes) --end;
        else if ((lead & 0xF8U) == 0xF0U && end + 3 > maxBytes) --end;
    }
    return clean.substr(0, end);
}

// CPP-130: checked increment throwing Validation/Conflict on INT64_MAX.
std::int64_t checkedNextRevision(std::int64_t current) {
    const auto next = store::tryNextRevision(current);
    if (!next) {
        throw store::refuse(ErrorCode::Validation, "document revision reached maximum representable value");
    }
    return *next;
}

bool tableHasColumn(sqlite3* db, std::string_view table, std::string_view column) {
    Statement q(db, "PRAGMA table_info(" + std::string(table) + ")");
    while (q.row()) {
        if (savesql::textOf(q.all(), "name") == column) return true;
    }
    store::requireOk(db, q, "table_info lookup for " + std::string(table));
    return false;
}

// CPP-65: checked insertion of a private file-journal commit marker before SQLite commit.
void insertLiveFileMutationMarker(sqlite3* db, const std::string& docId, const std::string& mutationId,
                                  const std::string& timestampIso) {
    Statement insFileMut(db, "INSERT INTO document_mutations "
                             "(id, kind, document_id, mutation_id, result_updated_at, schema_version, "
                             "stripped_json, left_file_json, created_at) VALUES (?, ?, ?, ?, ?, 0, '{}', NULL, ?)");
    if (!insFileMut.text(transport::randomHex32())
             .text(std::string(filebatch::kLiveFileMutationKind))
             .text(docId)
             .text(mutationId)
             .text(timestampIso)
             .text(timestampIso)
             .done() ||
        sqlite3_changes(db) != 1) {
        throw store::refuse(ErrorCode::Internal,
                            std::string("failed inserting live file commit marker: ") + sqlite3_errmsg(db));
    }
}

struct PublishedFileBaseline {
    std::string fileHash;
    std::string filePath;
};

// Preserves the last successfully published file hash before a live mutation clears `file_hash`.
// If the row is already dirty (`file_hash` empty), any previously saved baseline is kept untouched.
void preservePublishedFileBaseline(sqlite3* db, std::string_view canonicalKind, const std::string& docId,
                                   const Row& priorRow, const std::string& timestampIso) {
    const std::string priorPath = savesql::textOf(priorRow, "file_path");
    const std::string priorHash = savesql::textOf(priorRow, "file_hash");
    if (priorPath.empty() || priorHash.empty()) return;
    const Json payload = {{"fileHash", priorHash}, {"filePath", priorPath}};
    Statement upsert(db, "INSERT OR REPLACE INTO document_mutations "
                         "(id, kind, document_id, mutation_id, result_updated_at, schema_version, "
                         "stripped_json, left_file_json, created_at) VALUES (?, ?, ?, ?, ?, 0, ?, NULL, ?)");
    if (!upsert.text(transport::randomHex32())
             .text(std::string(kPublishedFileBaselineKind))
             .text(docId)
             .text(std::string(canonicalKind))
             .text(timestampIso)
             .text(payload.dump())
             .text(timestampIso)
             .done()) {
        throw store::refuse(ErrorCode::Internal,
                            std::string("failed recording published file baseline: ") + sqlite3_errmsg(db));
    }
}

std::optional<PublishedFileBaseline> loadPublishedFileBaseline(sqlite3* db, std::string_view canonicalKind,
                                                               const std::string& docId) {
    Statement q(db, "SELECT stripped_json FROM document_mutations "
                    "WHERE kind = ? AND document_id = ? AND mutation_id = ? LIMIT 1");
    if (!q.text(std::string(kPublishedFileBaselineKind))
             .text(docId)
             .text(std::string(canonicalKind))
             .row()) {
        store::requireOk(db, q, "published file baseline lookup");
        return std::nullopt;
    }
    const std::string raw = savesql::textOf(q.all(), "stripped_json");
    const Json parsed = Json::parse(raw, nullptr, false);
    if (!parsed.is_object()) return std::nullopt;
    const std::string hash = store::stringOf(parsed, "fileHash");
    if (hash.empty()) return std::nullopt;
    return PublishedFileBaseline{hash, store::stringOf(parsed, "filePath")};
}

void clearPublishedFileBaseline(sqlite3* db, std::string_view canonicalKind, const std::string& docId) {
    Statement del(db, "DELETE FROM document_mutations WHERE kind = ? AND document_id = ? AND mutation_id = ?");
    if (!del.text(std::string(kPublishedFileBaselineKind))
             .text(docId)
             .text(std::string(canonicalKind))
             .done()) {
        throw store::refuse(ErrorCode::Internal,
                            std::string("failed clearing published file baseline: ") + sqlite3_errmsg(db));
    }
}

// CPP-72: strict JSON parser wrapper rejecting embedded NUL, invalid UTF-8, and excessive depth.
Ordered parseOrderedStrictOrCorrupt(std::string_view text, const std::string& what) {
    std::string errMsg;
    Ordered parsed;
    if (!savejson::parseStrict(text, parsed, errMsg, savejson::kMaxJsonDepth)) {
        throw store::refuse(ErrorCode::Corrupt, what + " is not valid JSON" + (errMsg.empty() ? "" : (": " + errMsg)));
    }
    return parsed;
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
    // CPP-134: apply project scope inside short-prefix lookup before LIMIT 2.
    auto found = store::findOwnedScoped(db, table, userId, requestedId, scope);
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

// CPP-58: resolves the project/workspace folder for a loaded document, preferring a game's assigned workspace_id.
std::optional<store::ProjectFolder> resolveDocumentFolder(sqlite3* db, const std::string& userId, const LoadedDoc& loaded) {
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
            store::requireOk(db, ws, "game workspace lookup");
        }
    }
    return store::folderOf(db, userId, loaded.projectId);
}

// Reads a file's raw bytes if it exists inside an authorized project folder.
std::optional<std::string> readFileInFolder(const fs::path& folder, const std::string& relPath) {
    if (relPath.empty()) return std::nullopt;
    const fs::path full = folder / wire::pathFromUtf8(relPath);
    if (!store::insideFolder(folder, full)) return std::nullopt;
    std::string out;
    if (!gapfiles::readChunks(full, [&](const char* data, std::size_t n) { out.append(data, n); })) {
        return std::nullopt;
    }
    return out;
}

std::optional<std::string> readProjectFileBytes(sqlite3* db, const std::string& userId,
                                                const LoadedDoc& loaded, const std::string& relPath) {
    const auto folder = resolveDocumentFolder(db, userId, loaded);
    if (!folder) return std::nullopt;
    return readFileInFolder(folder->folder, relPath);
}

std::string gameSourceRootOf(const Row& row) {
    std::string root = savesql::textOf(row, "source_root");
    while (!root.empty() && root.back() == '/') root.pop_back();
    return root;
}

std::string fileRelPathForAuthoritative(std::string_view canonicalKind, const Row& row) {
    if (canonicalKind == "game") {
        const std::string root = gameSourceRootOf(row);
        if (root.empty()) return {};
        return root + "/draft.json";
    }
    return savesql::textOf(row, "workspace_path");
}

bool isSafePathSegment(std::string_view segment) noexcept {
    if (segment.empty() || segment == "." || segment == "..") return false;
    for (const char c : segment) {
        if (c == '/' || c == '\\' || c == '\0') return false;
    }
    return true;
}

std::string base64UrlEncode(std::string_view bytes) {
    static constexpr std::string_view kAlphabet =
        "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    std::string out;
    out.reserve((bytes.size() * 4U + 2U) / 3U);
    std::uint32_t buffer = 0;
    int bits = 0;
    for (const char c : bytes) {
        buffer = (buffer << 8U) | static_cast<unsigned char>(c);
        bits += 8;
        while (bits >= 6) {
            bits -= 6;
            out.push_back(kAlphabet[(buffer >> static_cast<unsigned>(bits)) & 0x3FU]);
        }
    }
    if (bits > 0) {
        out.push_back(kAlphabet[(buffer << static_cast<unsigned>(6 - bits)) & 0x3FU]);
    }
    return out;
}

std::optional<std::string> parseGameDraftVersionDigest(std::string_view draftVer) {
    // Matches packages/models/src/game.ts `parseGameDraftVersionInfo`:
    //   ^([a-f0-9]{64})(?:\.([A-Za-z0-9_-]+)\.([a-f0-9]{32}))?$
    if (draftVer.size() == 64 && isLowerHex64(draftVer)) {
        return std::string(draftVer);
    }
    if (draftVer.size() > 65 && draftVer[64] == '.' && isLowerHex64(draftVer.substr(0, 64))) {
        const std::size_t dot2 = draftVer.find('.', 65);
        if (dot2 != std::string_view::npos && dot2 > 65 && draftVer.find('.', dot2 + 1) == std::string_view::npos) {
            const std::string_view b64 = draftVer.substr(65, dot2 - 65);
            const std::string_view randHex = draftVer.substr(dot2 + 1);
            const bool validB64 = std::all_of(b64.begin(), b64.end(), [](char c) {
                return (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '-' || c == '_';
            });
            if (validB64 && isLowerHex32(randHex)) {
                return std::string(draftVer.substr(0, 64));
            }
        }
    }
    return std::nullopt;
}

bool isValidGameDraftMirrorForRow(std::string_view bytes, const Row& row,
                                  const std::optional<std::string>& expectedDigest) {
    if (expectedDigest && wire::sha256Hex(bytes) != *expectedDigest) {
        return false;
    }
    Ordered parsed;
    std::string errMsg;
    if (!savejson::parseStrict(bytes, parsed, errMsg, savejson::kMaxJsonDepth) || !parsed.is_object()) {
        return false;
    }
    const std::string rowId = savesql::textOf(row, "id");
    const std::string currentRev = savesql::textOf(row, "current_revision");
    if (expectedDigest) {
        if (!rowId.empty() &&
            (!parsed.contains("id") || !parsed["id"].is_string() || parsed["id"].get<std::string>() != rowId)) {
            return false;
        }
        if (!currentRev.empty() && (!parsed.contains("revision") || !parsed["revision"].is_string() ||
                                    parsed["revision"].get<std::string>() != currentRev)) {
            return false;
        }
        return true;
    }
    if (!rowId.empty() && parsed.contains("id") && parsed["id"].is_string() && parsed["id"].get<std::string>() != rowId) {
        return false;
    }
    if (!currentRev.empty() && parsed.contains("revision") && parsed["revision"].is_string() &&
        parsed["revision"].get<std::string>() != currentRev) {
        return false;
    }
    return true;
}

// CPP-58 / F1 / ASTRA-PY-12: reads authoritative game draft bytes matching `Game.readDraft()`:
//   - When `draft_version_id` is empty (published or fresh game):
//       1. <source_root>/revisions/<current_revision>/game.json
//       2. <source_root>/native/initial.json
//     Never opens an obsolete `draft.json` mirror ahead of the current published revision.
//   - When `draft_version_id` is set:
//       1. <source_root>/drafts/<draft_version_id>.json (or <digest>.json)
//       2. <source_root>/draft.json ONLY when verified against the row's digest, game id, and revision
//       3. <source_root>/native/<draft_version_id>.json
std::optional<std::string> readGameDraftBytes(const fs::path& folder, const Row& row, std::string* resolvedRelOut = nullptr) {
    const std::string root = gameSourceRootOf(row);
    if (root.empty()) return std::nullopt;
    const std::string draftVer = savesql::textOf(row, "draft_version_id");
    const std::string currentRev = savesql::textOf(row, "current_revision");
    if (draftVer.empty()) {
        if (isSafePathSegment(currentRev)) {
            const std::string revRel = root + "/revisions/" + currentRev + "/game.json";
            if (auto bytes = readFileInFolder(folder, revRel)) {
                if (resolvedRelOut != nullptr) *resolvedRelOut = revRel;
                return bytes;
            }
        }
        const std::string nativeRel = root + "/native/initial.json";
        if (auto bytes = readFileInFolder(folder, nativeRel)) {
            if (resolvedRelOut != nullptr) *resolvedRelOut = nativeRel;
            return bytes;
        }
        return std::nullopt;
    }

    if (isSafePathSegment(draftVer)) {
        const std::string verRel = root + "/drafts/" + draftVer + ".json";
        if (auto bytes = readFileInFolder(folder, verRel)) {
            if (resolvedRelOut != nullptr) *resolvedRelOut = verRel;
            return bytes;
        }
        if (const auto dot = draftVer.find('.'); dot != std::string::npos && dot > 0) {
            const std::string shortVer = draftVer.substr(0, dot);
            if (isSafePathSegment(shortVer)) {
                const std::string shortRel = root + "/drafts/" + shortVer + ".json";
                if (auto bytes = readFileInFolder(folder, shortRel)) {
                    if (resolvedRelOut != nullptr) *resolvedRelOut = shortRel;
                    return bytes;
                }
            }
        }
    }

    const std::string mirrorRel = root + "/draft.json";
    if (auto mirrorBytes = readFileInFolder(folder, mirrorRel)) {
        const auto expectedDigest = parseGameDraftVersionDigest(draftVer);
        if (isValidGameDraftMirrorForRow(*mirrorBytes, row, expectedDigest)) {
            if (resolvedRelOut != nullptr) *resolvedRelOut = mirrorRel;
            return mirrorBytes;
        }
    }

    if (isSafePathSegment(draftVer)) {
        const std::string nativeRel = root + "/native/" + draftVer + ".json";
        if (auto bytes = readFileInFolder(folder, nativeRel)) {
            if (resolvedRelOut != nullptr) *resolvedRelOut = nativeRel;
            return bytes;
        }
    }
    return std::nullopt;
}

// CPP-58 / F2: matches packages/models/src/game.ts `newGameDraftVersionId` / `parseGameDraftVersionInfo`
// (`<64-char sha256>.<base64url(baseUpdatedAt)>.<32-char hex>`, or `<64-char sha256>` when baseUpdatedAt is empty).
std::string newGameDraftVersionId(std::string_view bytes, std::string_view baseUpdatedAt) {
    const std::string digest = wire::sha256Hex(bytes);
    if (baseUpdatedAt.empty()) {
        return digest;
    }
    return digest + "." + base64UrlEncode(baseUpdatedAt) + "." + transport::randomHex32();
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

std::string_view stripOptionalUtf8Bom(std::string_view bytes) noexcept {
    if (bytes.size() >= 3 &&
        static_cast<unsigned char>(bytes[0]) == 0xEF &&
        static_cast<unsigned char>(bytes[1]) == 0xBB &&
        static_cast<unsigned char>(bytes[2]) == 0xBF) {
        return bytes.substr(3);
    }
    return bytes;
}

bool looksLikeJsonObjectBytes(std::string_view bytes) noexcept {
    const std::string_view view = stripOptionalUtf8Bom(bytes);
    for (const char ch : view) {
        if (ch == ' ' || ch == '\t' || ch == '\n' || ch == '\r') continue;
        return ch == '{';
    }
    return false;
}

// Builds the live `document` object for a loaded row.
Ordered documentPayloadOf(sqlite3* db, const std::string& userId, const LoadedDoc& loaded) {
    if (loaded.kind == "workflow") {
        Ordered doc = Ordered::object();
        doc["name"] = savesql::textOf(loaded.row, "name");
        if (const auto desc = savesql::optionalText(loaded.row, "description")) doc["description"] = *desc;
        else doc["description"] = nullptr;
        const std::string tagsText = savesql::textOf(loaded.row, "tags");
        if (tagsText.empty()) {
            doc["tags"] = savesql::optionalText(loaded.row, "tags").has_value() ? Ordered::array() : Ordered(nullptr);
        } else {
            Ordered tags = parseOrderedStrictOrCorrupt(tagsText, "workflow " + loaded.id + " tags column");
            if (!tags.is_array()) {
                throw store::refuse(ErrorCode::Corrupt, "workflow " + loaded.id + " tags column must be a JSON array");
            }
            doc["tags"] = std::move(tags);
        }
        const std::string settingsText = savesql::textOf(loaded.row, "settings");
        if (settingsText.empty()) {
            doc["settings"] = savesql::optionalText(loaded.row, "settings").has_value() ? Ordered::object() : Ordered(nullptr);
        } else {
            Ordered settings = parseOrderedStrictOrCorrupt(settingsText, "workflow " + loaded.id + " settings column");
            if (!settings.is_object()) {
                throw store::refuse(ErrorCode::Corrupt, "workflow " + loaded.id + " settings column must be a JSON object");
            }
            doc["settings"] = std::move(settings);
        }
        const std::string access = savesql::optionalText(loaded.row, "access").value_or("private");
        doc["access"] = access.empty() ? std::string("private") : access;
        const std::string graphText = savesql::textOf(loaded.row, "graph");
        Ordered graph;
        if (graphText.empty()) {
            graph = Ordered::object();
            graph["nodes"] = Ordered::array();
            graph["edges"] = Ordered::array();
        } else {
            graph = parseOrderedStrictOrCorrupt(graphText, "workflow " + loaded.id + " graph column");
            if (!graph.is_object()) {
                throw store::refuse(ErrorCode::Corrupt, "workflow " + loaded.id + " graph column must be a JSON object");
            }
            if (graph.contains("nodes") && !graph["nodes"].is_array()) {
                throw store::refuse(ErrorCode::Corrupt, "workflow " + loaded.id + " graph.nodes must be an array");
            }
            if (graph.contains("edges") && !graph["edges"].is_array()) {
                throw store::refuse(ErrorCode::Corrupt, "workflow " + loaded.id + " graph.edges must be an array");
            }
            if (!graph.contains("nodes")) graph["nodes"] = Ordered::array();
            if (!graph.contains("edges")) graph["edges"] = Ordered::array();
        }
        doc["graph"] = std::move(graph);
        return doc;
    }
    if (loaded.kind == "game") {
        const auto folder = resolveDocumentFolder(db, userId, loaded);
        if (!folder) {
            throw store::refuse(ErrorCode::Unavailable, "game " + loaded.id + " workspace folder is unavailable");
        }
        if (const auto bytes = readGameDraftBytes(folder->folder, loaded.row)) {
            Ordered parsed = parseOrderedStrictOrCorrupt(*bytes, "game " + loaded.id + " draft file");
            if (!parsed.is_object()) {
                throw store::refuse(ErrorCode::Corrupt, "game " + loaded.id + " draft file must be a JSON object");
            }
            return parsed;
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
        doc["id"] = loaded.id;
        doc["name"] = savesql::textOf(loaded.row, "name");
        doc["content_type"] = savesql::optionalText(loaded.row, "content_type").value_or("model/gltf-binary");
        doc["workspace_path"] = savesql::textOf(loaded.row, "workspace_path");
        doc["content_hash"] = savesql::textOf(loaded.row, "content_hash");
        doc["size"] = savesql::integerOf(loaded.row, "size");
        const std::string rel = fileRelPathForAuthoritative(loaded.kind, loaded.row);
        std::optional<Ordered> scene;
        if (const auto bytes = readProjectFileBytes(db, userId, loaded, rel);
            bytes && looksLikeJsonObjectBytes(*bytes)) {
            Ordered parsed = parseOrderedStrictOrCorrupt(std::string(stripOptionalUtf8Bom(*bytes)),
                                                         "model3d " + loaded.id + " scene file");
            if (parsed.is_object()) {
                scene = std::move(parsed);
            }
        }
        if (!scene) {
            if (const auto metaText = savesql::optionalText(loaded.row, "metadata"); metaText && !metaText->empty()) {
                Ordered meta = parseOrderedStrictOrCorrupt(*metaText, "model3d " + loaded.id + " metadata column");
                if (!meta.is_object()) {
                    throw store::refuse(ErrorCode::Corrupt, "model3d " + loaded.id + " metadata column must be a JSON object");
                }
                if (meta.contains("scene") && meta["scene"].is_object()) {
                    scene = meta["scene"];
                } else if (meta.contains("model3d_scene") && meta["model3d_scene"].is_object()) {
                    scene = meta["model3d_scene"];
                }
            }
        }
        if (scene) {
            doc["scene"] = std::move(*scene);
        }
        return doc;
    }
    const std::string bodyText = savesql::textOf(loaded.row, "document");
    if (loaded.kind == "timeline") {
        Ordered doc = Ordered::object();
        if (!bodyText.empty()) {
            Ordered parsed = parseOrderedStrictOrCorrupt(bodyText, loaded.kind + " " + loaded.id + " document column");
            if (!parsed.is_object()) {
                throw store::refuse(ErrorCode::Corrupt, loaded.kind + " " + loaded.id + " document column must be a JSON object");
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
    Ordered doc = parseOrderedStrictOrCorrupt(bodyText, loaded.kind + " " + loaded.id + " document column");
    if (!doc.is_object()) {
        throw store::refuse(ErrorCode::Corrupt, loaded.kind + " " + loaded.id + " document column must be a JSON object");
    }
    return unwrapInnerDocument(loaded.kind, doc);
}

// Queries `DocumentHistorySummary` from `document_undo_entries`.
Json queryHistorySummaryImpl(sqlite3* db, std::string_view canonicalKind, const std::string& docId) {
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

bool tableExistsLocal(sqlite3* db, const char* table) {
    Statement q(db, "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?");
    const bool found = q.text(table).row();
    store::requireOk(db, q, "table existence check");
    return found;
}

// CPP-62 / CPP-63: collect live undo blob hashes, traversing retained sketch snapshot blobs
// and checking every SQLite statement for errors so incomplete scans never cause destructive GC.
std::unordered_set<std::string> collectLiveUndoBlobHashes(sqlite3* db, const fs::path& blobBaseDir) {
    std::unordered_set<std::string> live;
    if (tableExistsLocal(db, "document_undo_entries")) {
        Statement q(db, "SELECT kind, payload_format, forward_payload, inverse_payload FROM document_undo_entries");
        while (q.row()) {
            const Row r = q.all();
            collectUndoRowBlobHashes(savesql::textOf(r, "kind"), savesql::textOf(r, "payload_format"),
                                     savesql::textOf(r, "forward_payload"), savesql::textOf(r, "inverse_payload"),
                                     &blobBaseDir, live);
        }
        store::requireOk(db, q, "undo blob GC scan");
    }
    for (const char* table : {"image_documents", "image_document_versions"}) {
        if (!tableExistsLocal(db, table)) continue;
        Statement q(db, std::string("SELECT document FROM ") + table + " WHERE document IS NOT NULL");
        while (q.row()) {
            collectNtLayerHashes(savesql::textOf(q.all(), "document"), live);
        }
        store::requireOk(db, q, std::string(table) + " ntlayer GC scan");
    }
    if (tableExistsLocal(db, "nodetool_deleted_documents")) {
        Statement q(db, "SELECT payload FROM nodetool_deleted_documents WHERE payload IS NOT NULL");
        while (q.row()) {
            const std::string payload = savesql::textOf(q.all(), "payload");
            collectNtLayerHashes(payload, live);
            if (auto h = extractSnapshotBlobHash(payload)) {
                live.insert(*h);
                if (const auto blobBytes = loadUndoBlob(blobBaseDir, *h)) {
                    collectNtLayerHashes(*blobBytes, live);
                }
            }
        }
        store::requireOk(db, q, "nodetool_deleted_documents ntlayer GC scan");
    }
    return live;
}

bool dirHasSweepableUndoBlobs(const fs::path& dir,
                              const std::unordered_set<std::string>& justRemovedHashes,
                              std::chrono::seconds minAge) noexcept {
    std::error_code ec;
    if (!fs::is_directory(fs::symlink_status(dir, ec))) return false;
    if (!justRemovedHashes.empty()) {
        for (const std::string& h : justRemovedHashes) {
            if (!isLowerHex64(h)) continue;
            std::error_code stEc;
            if (fs::is_regular_file(fs::symlink_status(dir / h, stEc)) && !stEc) return true;
        }
    }
    const auto fileNow = fs::file_time_type::clock::now();
    for (auto it = fs::directory_iterator(dir, ec); !ec && it != fs::directory_iterator(); it.increment(ec)) {
        std::error_code stEc;
        const auto st = fs::symlink_status(it->path(), stEc);
        if (stEc || !fs::is_regular_file(st)) continue;
        if (!isLowerHex64(wire::pathUtf8(it->path().filename()))) continue;
        if (minAge.count() <= 0) return true;
        std::error_code mtimeEc;
        const auto mtime = fs::last_write_time(it->path(), mtimeEc);
        if (!mtimeEc && mtime + minAge <= fileNow) return true;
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
// CPP-72: throws ErrorCode::Corrupt on malformed non-empty JSON columns instead of silently writing {}.
std::string serializeProjectJsonFile(std::string_view canonicalKind, const Row& row) {
    Ordered file = Ordered::object();
    const std::string id = savesql::textOf(row, "id");
    const auto parseRequiredObj = [&](const std::string& raw, const char* colName) -> Ordered {
        if (raw.empty()) return Ordered::object();
        Ordered parsed = parseOrderedStrictOrCorrupt(raw, std::string(canonicalKind) + " " + id + " " + colName);
        if (!parsed.is_object()) {
            throw store::refuse(ErrorCode::Corrupt,
                                std::string(canonicalKind) + " " + id + " " + colName + " must be a JSON object");
        }
        return parsed;
    };
    if (canonicalKind == "workflow") {
        file["format"] = "nodetool.workflow";
        file["version"] = 1;
        file["id"] = id;
        if (const auto desc = savesql::optionalText(row, "description")) file["description"] = *desc;
        else file["description"] = nullptr;
        const std::string tagsRaw = savesql::textOf(row, "tags");
        if (tagsRaw.empty()) {
            file["tags"] = savesql::optionalText(row, "tags").has_value() ? Ordered::array() : Ordered(nullptr);
        } else {
            Ordered tags = parseOrderedStrictOrCorrupt(tagsRaw, "workflow " + id + " tags");
            if (!tags.is_array()) {
                throw store::refuse(ErrorCode::Corrupt, "workflow " + id + " tags must be a JSON array");
            }
            file["tags"] = std::move(tags);
        }
        if (const auto rm = savesql::optionalText(row, "run_mode")) file["run_mode"] = *rm;
        else file["run_mode"] = nullptr;
        const std::string setRaw = savesql::textOf(row, "settings");
        if (setRaw.empty()) {
            file["settings"] = savesql::optionalText(row, "settings").has_value() ? Ordered::object() : Ordered(nullptr);
        } else {
            file["settings"] = parseRequiredObj(setRaw, "settings");
        }
        file["graph"] = parseRequiredObj(savesql::textOf(row, "graph"), "graph");
    } else if (canonicalKind == "timeline") {
        file["format"] = "nodetool.timeline";
        file["version"] = 1;
        file["id"] = id;
        file["fps"] = savesql::integerOf(row, "fps");
        file["width"] = savesql::integerOf(row, "width");
        file["height"] = savesql::integerOf(row, "height");
        file["duration_ms"] = savesql::integerOf(row, "duration_ms");
        file["document"] = parseRequiredObj(savesql::textOf(row, "document"), "document");
    } else if (canonicalKind == "script") {
        file["format"] = "nodetool.script";
        file["version"] = 1;
        file["id"] = id;
        file["document"] = parseRequiredObj(savesql::textOf(row, "document"), "document");
    } else if (canonicalKind == "storyboard") {
        file["format"] = "nodetool.storyboard";
        file["version"] = 1;
        file["id"] = id;
        file["document"] = parseRequiredObj(savesql::textOf(row, "document"), "document");
    } else if (canonicalKind == "application") {
        file["format"] = "nodetool.app";
        file["version"] = 1;
        file["id"] = id;
        file["description"] = savesql::optionalText(row, "description").value_or(std::string());
        file["document"] = parseRequiredObj(savesql::textOf(row, "document"), "document");
    } else if (canonicalKind == "jsscript") {
        file["format"] = "nodetool.jsscript";
        file["version"] = 1;
        file["id"] = id;
        file["document"] = parseRequiredObj(savesql::textOf(row, "document"), "document");
    }
    return savejson::stringifyExact(file, 2) + "\n";
}

// CPP-141: derives sanitized project-folder JSON filename matching document name while staying in the same folder.
std::string sanitizeDocumentStem(std::string_view name) {
    std::string out;
    out.reserve(name.size());
    for (const char ch : name) {
        const unsigned char b = static_cast<unsigned char>(ch);
        if (b < 0x20 || b == 0x7F || std::string_view("<>:\"/\\|?*").find(ch) != std::string_view::npos) {
            out.push_back('-');
        } else {
            out.push_back(ch);
        }
    }
    while (!out.empty() && (out.front() == ' ' || out.front() == '.')) out.erase(out.begin());
    while (!out.empty() && (out.back() == ' ' || out.back() == '.')) out.pop_back();
    if (out.empty()) return "untitled";
    if (out.size() > 120) out = truncateUtf8(out, 120);
    return out;
}

std::string jsonFileSuffixForKind(std::string_view canonicalKind) noexcept {
    if (canonicalKind == "workflow") return ".workflow.json";
    if (canonicalKind == "timeline") return ".timeline.json";
    if (canonicalKind == "script") return ".script.json";
    if (canonicalKind == "storyboard") return ".storyboard.json";
    if (canonicalKind == "application") return ".app.json";
    if (canonicalKind == "jsscript") return ".jsscript.json";
    return ".json";
}

std::string resolveRenamedJsonFilePath(const fs::path& folder, std::string_view canonicalKind,
                                       const std::string& currentRelPath, const std::string& docName) {
    if (currentRelPath.empty() || docName.empty()) return currentRelPath;
    const std::string suffix = jsonFileSuffixForKind(canonicalKind);
    if (!currentRelPath.ends_with(suffix)) return currentRelPath;
    const std::size_t slash = currentRelPath.rfind('/');
    const std::string dir = (slash == std::string::npos) ? std::string() : currentRelPath.substr(0, slash + 1);
    const std::string curFile = (slash == std::string::npos) ? currentRelPath : currentRelPath.substr(slash + 1);
    const std::string curStem = curFile.substr(0, curFile.size() - suffix.size());
    const std::string wantedStem = sanitizeDocumentStem(docName);
    if (curStem == wantedStem) return currentRelPath;
    // Also keep existing suffixed rename (`Foo-2.workflow.json`) if it already matches this doc's stem!
    if (curStem.starts_with(wantedStem + "-")) {
        const std::string tail = curStem.substr(wantedStem.size() + 1);
        if (!tail.empty() && std::all_of(tail.begin(), tail.end(), [](char c) { return c >= '0' && c <= '9'; })) {
            return currentRelPath;
        }
    }
    for (int n = 1; n <= 9999; ++n) {
        const std::string candidateStem = (n == 1) ? wantedStem : (wantedStem + "-" + std::to_string(n));
        const std::string candidate = dir + candidateStem + suffix;
        if (candidate == currentRelPath) return currentRelPath;
        std::error_code ec;
        if (!fs::exists(folder / wire::pathFromUtf8(candidate), ec)) {
            return candidate;
        }
    }
    return currentRelPath;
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

struct UndoPruneResult {
    bool prunedAny = false;
    std::unordered_set<std::string> candidateBlobHashes;
    bool mayAffectBlobs() const noexcept { return !candidateBlobHashes.empty(); }
};

const fs::path* resolveBlobBaseLazily(sqlite3* db, const fs::path& database, const std::string& userId,
                                      const std::string& projectId, std::string_view docKind,
                                      std::string_view payloadFormat,
                                      std::optional<fs::path>& cachedBase, bool& attempted) {
    if (payloadFormat != "snapshot_ref" || (docKind != "image_document" && docKind != "sketch")) {
        return nullptr;
    }
    if (!attempted) {
        const auto folder = store::folderOf(db, userId, projectId);
        cachedBase = folder ? folder->folder : database.parent_path();
        attempted = true;
    }
    return cachedBase ? &*cachedBase : nullptr;
}

void pruneUndoEntries(sqlite3* db, const fs::path& database, const std::string& userId,
                      const std::string& projectId, std::string_view canonicalKind,
                      const std::string& docId, UndoPruneResult& out) {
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
    std::optional<fs::path> cachedBase;
    bool resolvedBase = false;
    for (std::size_t i = 0; i < dropCount; ++i) {
        Statement rowQ(db, "SELECT kind, payload_format, forward_payload, inverse_payload "
                           "FROM document_undo_entries WHERE id = ? LIMIT 1");
        if (rowQ.text(applied[i].id).row()) {
            const Row r = rowQ.all();
            const std::string docKind = savesql::textOf(r, "kind");
            const std::string fmt = savesql::textOf(r, "payload_format");
            const fs::path* basePtr = resolveBlobBaseLazily(db, database, userId, projectId, docKind, fmt,
                                                            cachedBase, resolvedBase);
            collectUndoRowBlobHashes(docKind, fmt, savesql::textOf(r, "forward_payload"),
                                     savesql::textOf(r, "inverse_payload"), basePtr, out.candidateBlobHashes);
        }
        store::requireOk(db, rowQ, "undo prune blob scan");

        Statement del(db, "DELETE FROM document_undo_entries WHERE id = ?");
        if (!del.text(applied[i].id).done()) {
            throw store::refuse(ErrorCode::Internal, std::string("failed pruning undo entry: ") + sqlite3_errmsg(db));
        }
        out.prunedAny = true;
    }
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
    return savejson::stringifyExact(d, 0);
}

// CPP-69: extracts RFC 6902 op array from either a bare array or `{"format":"json_patch","ops":[...]}` envelope.
std::optional<Ordered> extractJsonPatchOpsArray(std::string_view payload) {
    const Ordered parsed = Ordered::parse(payload, nullptr, false);
    if (parsed.is_discarded()) return std::nullopt;
    if (parsed.is_array()) return parsed;
    if (parsed.is_object() && parsed.contains("format") && parsed["format"].is_string() &&
        parsed["format"].get_ref<const std::string&>() == "json_patch" &&
        parsed.contains("ops") && parsed["ops"].is_array()) {
        return parsed["ops"];
    }
    return std::nullopt;
}

UndoPruneResult pushUndoEntry(sqlite3* db, const fs::path& database, const std::string& projectId,
                              std::string_view canonicalKind, const std::string& docId,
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
    UndoPruneResult out;
    std::optional<fs::path> cachedBase;
    bool resolvedBase = false;
    // 1. Collect any blob hashes referenced by the undone redo branch, then clear it only if present.
    {
        bool hasUndone = false;
        Statement undoneQ(db, "SELECT kind, payload_format, forward_payload, inverse_payload "
                              "FROM document_undo_entries WHERE kind = ? AND document_id = ? AND state = 'undone'");
        undoneQ.text(std::string(canonicalKind)).text(docId);
        while (undoneQ.row()) {
            hasUndone = true;
            const Row r = undoneQ.all();
            const std::string docKind = savesql::textOf(r, "kind");
            const std::string fmt = savesql::textOf(r, "payload_format");
            const fs::path* basePtr = resolveBlobBaseLazily(db, database, ownerUserId, projectId, docKind, fmt,
                                                            cachedBase, resolvedBase);
            collectUndoRowBlobHashes(docKind, fmt, savesql::textOf(r, "forward_payload"),
                                     savesql::textOf(r, "inverse_payload"), basePtr, out.candidateBlobHashes);
        }
        store::requireOk(db, undoneQ, "redo branch blob scan");
        if (hasUndone) {
            Statement clearRedo(db, "DELETE FROM document_undo_entries WHERE kind = ? AND document_id = ? AND state = 'undone'");
            if (!clearRedo.text(std::string(canonicalKind)).text(docId).done()) {
                throw store::refuse(ErrorCode::Internal, std::string("failed clearing redo branch: ") + sqlite3_errmsg(db));
            }
            if (sqlite3_changes(db) > 0) out.prunedAny = true;
        }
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
                std::string composedForward;
                std::string composedInverse;
                bool canCoalesce = false;
                if (payloadFormat == "delta" && canonicalKind == "workflow" &&
                    beforeDoc != nullptr && afterDoc != nullptr) {
                    workflow_core prevCore;
                    if (prevCore.init(savejson::stringifyExact(*beforeDoc, 0)).ok) {
                        const auto undone = prevCore.applyDelta(savesql::textOf(prev, "inverse_payload"));
                        if (undone.ok) {
                            const Ordered& origDoc = prevCore.document();
                            Ordered ops = Ordered::array();
                            if (afterDoc->contains("graph") && (*afterDoc)["graph"].is_object()) {
                                Ordered replaceOp = Ordered::object();
                                replaceOp["op"] = "replaceGraph";
                                replaceOp["graph"] = (*afterDoc)["graph"];
                                ops.push_back(std::move(replaceOp));
                            }
                            bool metaOk = true;
                            Ordered metaOp = Ordered::object();
                            metaOp["op"] = "setWorkflowMeta";
                            bool hasMetaOp = false;
                            for (const char* key : {"name", "description", "tags", "settings", "access"}) {
                                const auto oIt = origDoc.find(key);
                                const auto aIt = afterDoc->find(key);
                                if (aIt != afterDoc->end()) {
                                    if (oIt == origDoc.end() || savejson::stringifyExact(*oIt, 0) != savejson::stringifyExact(*aIt, 0)) {
                                        metaOp[key] = *aIt;
                                        hasMetaOp = true;
                                    }
                                } else if (oIt != origDoc.end()) {
                                    metaOk = false;
                                    break;
                                }
                            }
                            if (metaOk && hasMetaOp) {
                                ops.push_back(std::move(metaOp));
                            }
                            if (metaOk && !ops.empty()) {
                                const auto net = prevCore.applyBatch(savejson::stringifyExact(ops, 0), "");
                                if (net.ok) {
                                    if (net.changed) {
                                        composedForward = savejson::stringifyExact(net.delta, 0);
                                        composedInverse = savejson::stringifyExact(net.inverseDelta, 0);
                                    } else {
                                        composedForward = R"({"kind":"workflow","nodes":{"removed":[],"upserted":[]},"edges":{"removed":[],"upserted":[]},"links":{"removed":[],"upserted":[]},"meta":{"set":{},"unset":[]}})";
                                        composedInverse = composedForward;
                                    }
                                    canCoalesce = true;
                                }
                            } else if (metaOk && ops.empty()) {
                                composedForward = R"({"kind":"workflow","nodes":{"removed":[],"upserted":[]},"edges":{"removed":[],"upserted":[]},"links":{"removed":[],"upserted":[]},"meta":{"set":{},"unset":[]}})";
                                composedInverse = composedForward;
                                canCoalesce = true;
                            }
                        }
                    }
                } else if (payloadFormat == "delta" && canonicalKind == "script" &&
                           beforeDoc != nullptr && afterDoc != nullptr) {
                    script_core prevCore;
                    if (prevCore.init(savejson::stringifyExact(*beforeDoc, 0)).ok) {
                        const auto undone = prevCore.applyDelta(savesql::textOf(prev, "inverse_payload"));
                        if (undone.ok) {
                            const Ordered& origDoc = prevCore.document();
                            const bool wrapped = afterDoc->contains("document") && (*afterDoc)["document"].is_object();
                            Ordered replaceOp = Ordered::object();
                            replaceOp["op"] = "replaceScript";
                            replaceOp["document"] = wrapped ? (*afterDoc)["document"] : *afterDoc;
                            bool metaOk = true;
                            for (const char* key : {"name", "timelineId", "storyboardId"}) {
                                const auto oIt = origDoc.find(key);
                                const auto aIt = afterDoc->find(key);
                                if (aIt != afterDoc->end()) {
                                    replaceOp[key] = *aIt;
                                } else if (oIt != origDoc.end()) {
                                    metaOk = false;
                                    break;
                                }
                            }
                            if (metaOk) {
                                const auto net = prevCore.applyOp(savejson::stringifyExact(replaceOp, 0), "", 0);
                                if (net.ok) {
                                    if (net.changed) {
                                        composedForward = savejson::stringifyExact(net.delta, 0);
                                        composedInverse = savejson::stringifyExact(net.inverseDelta, 0);
                                    } else {
                                        composedForward = R"({"kind":"script"})";
                                        composedInverse = composedForward;
                                    }
                                    canCoalesce = true;
                                }
                            }
                        }
                    }
                } else if (payloadFormat == "delta" && canonicalKind == "storyboard" &&
                           beforeDoc != nullptr && afterDoc != nullptr) {
                    storyboard_core prevCore;
                    if (prevCore.init(savejson::stringifyExact(*beforeDoc, 0)).ok) {
                        const auto undone = prevCore.applyDelta(savesql::textOf(prev, "inverse_payload"));
                        if (undone.ok) {
                            const Ordered& origDoc = prevCore.document();
                            const bool wrapped = afterDoc->contains("document") && (*afterDoc)["document"].is_object();
                            Ordered replaceOp = Ordered::object();
                            replaceOp["op"] = "replaceStoryboard";
                            replaceOp["document"] = wrapped ? (*afterDoc)["document"] : *afterDoc;
                            bool metaOk = true;
                            for (const char* key : {"name", "timelineId"}) {
                                const auto oIt = origDoc.find(key);
                                const auto aIt = afterDoc->find(key);
                                if (aIt != afterDoc->end()) {
                                    replaceOp[key] = *aIt;
                                } else if (oIt != origDoc.end()) {
                                    metaOk = false;
                                    break;
                                }
                            }
                            if (metaOk) {
                                const auto net = prevCore.applyOp(savejson::stringifyExact(replaceOp, 0), "", 0);
                                if (net.ok) {
                                    if (net.changed) {
                                        composedForward = savejson::stringifyExact(net.delta, 0);
                                        composedInverse = savejson::stringifyExact(net.inverseDelta, 0);
                                    } else {
                                        composedForward = R"({"kind":"storyboard"})";
                                        composedInverse = composedForward;
                                    }
                                    canCoalesce = true;
                                }
                            }
                        }
                    }
                } else if (payloadFormat == "delta" && canonicalKind == "timeline" &&
                           beforeDoc != nullptr && afterDoc != nullptr) {
                    timeline_core prevCore;
                    if (prevCore.init(savejson::stringifyExact(*beforeDoc, 0)).ok) {
                        const auto undone = prevCore.applyDelta(savesql::textOf(prev, "inverse_payload"));
                        if (undone.ok) {
                            composedForward = savejson::stringifyExact(
                                timeline_core::computeDelta(undone.document, *afterDoc, false), 0);
                            composedInverse = savejson::stringifyExact(
                                timeline_core::computeDelta(*afterDoc, undone.document, false), 0);
                            canCoalesce = true;
                        }
                    }
                } else if (payloadFormat == "delta" && beforeDoc != nullptr && afterDoc != nullptr) {
                    if (const auto extraKind = nodetool::document_cores::extras::parseExtraDocumentKind(canonicalKind)) {
                        ExtraDocumentCore prevCore(*extraKind);
                        if (prevCore.init(savejson::stringifyExact(*beforeDoc, 0)).ok) {
                            const auto undone = prevCore.applyDelta(savesql::textOf(prev, "inverse_payload"));
                            if (undone.ok) {
                                const Ordered replaceOp = buildExtraReplaceOp(*extraKind, *afterDoc);
                                const auto net = prevCore.applyOp(savejson::stringifyExact(replaceOp, 0), "", 0);
                                if (net.ok) {
                                    if (net.changed) {
                                        composedForward = savejson::stringifyExact(net.delta, 0);
                                        composedInverse = savejson::stringifyExact(net.inverseDelta, 0);
                                    } else {
                                        composedForward = emptyExtraDeltaJson(*extraKind);
                                        composedInverse = composedForward;
                                    }
                                    canCoalesce = true;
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
                            canCoalesce = true;
                        } catch (...) { // NOLINT(bugprone-empty-catch): insert separate entry when diff composition fails
                        }
                    } else {
                        // CPP-69: normalize both bare arrays and `{"format":"json_patch","ops":[...]}` envelopes.
                        const auto prevF = extractJsonPatchOpsArray(savesql::textOf(prev, "forward_payload"));
                        const auto nextF = extractJsonPatchOpsArray(forwardPayload);
                        const auto prevI = extractJsonPatchOpsArray(savesql::textOf(prev, "inverse_payload"));
                        const auto nextI = extractJsonPatchOpsArray(inversePayload);
                        if (prevF && nextF && prevI && nextI) {
                            Ordered cf = *prevF;
                            for (const auto& op : *nextF) cf.push_back(op);
                            Ordered ci = *nextI;
                            for (const auto& op : *prevI) ci.push_back(op);
                            composedForward = savejson::stringifyExact(cf, 0);
                            composedInverse = savejson::stringifyExact(ci, 0);
                            canCoalesce = true;
                        }
                    }
                } else if (payloadFormat == "snapshot_ref") {
                    composedForward = forwardPayload;
                    composedInverse = savesql::textOf(prev, "inverse_payload");
                    canCoalesce = true;
                    // Intermediate snapshot blob replaced by newer forward snapshot may now be unreferenced.
                    const fs::path* basePtr = resolveBlobBaseLazily(db, database, ownerUserId, projectId,
                                                                    canonicalKind, prevFormat, cachedBase, resolvedBase);
                    collectUndoRowBlobHashes(canonicalKind, prevFormat, savesql::textOf(prev, "forward_payload"),
                                             savesql::textOf(prev, "inverse_payload"), basePtr,
                                             out.candidateBlobHashes);
                    out.prunedAny = true;
                }
                if (canCoalesce) {
                    const std::int64_t payloadBytes = static_cast<std::int64_t>(composedForward.size() + composedInverse.size());
                    Statement upd(db, "UPDATE document_undo_entries SET result_revision = ?, mutation_id = ?, "
                                      "forward_payload = ?, inverse_payload = ?, payload_bytes = ?, created_at = ?, "
                                      "label = CASE WHEN ? != '' THEN ? ELSE label END WHERE id = ?");
                    const std::string clampedLabel = truncateUtf8(label, 128);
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
        const std::string clampedLabel = truncateUtf8(label, 128);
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

    pruneUndoEntries(db, database, ownerUserId, projectId, canonicalKind, docId, out);
    return out;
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

// CPP-71: distinguish absent properties from explicit JSON null when updating nullable workflow metadata.
void persistWorkflowRow(sqlite3* db, const Row& priorRow, const std::string& userId, const std::string& docId,
                        const Ordered& nextDoc, std::int64_t nextRev, const std::string& nextUpdatedAt,
                        const std::string& actorInstance) {
    const std::string name = nextDoc.contains("name") && nextDoc["name"].is_string()
                                 ? nextDoc["name"].get<std::string>()
                                 : savesql::textOf(priorRow, "name");
    std::optional<std::string> description = savesql::optionalText(priorRow, "description");
    if (const auto it = nextDoc.find("description"); it != nextDoc.end()) {
        if (it->is_null()) description = std::nullopt;
        else if (it->is_string()) description = it->get<std::string>();
    }
    std::optional<std::string> tagsJson = savesql::optionalText(priorRow, "tags");
    if (const auto it = nextDoc.find("tags"); it != nextDoc.end()) {
        if (it->is_null()) tagsJson = std::nullopt;
        else if (it->is_array()) tagsJson = savejson::stringifyExact(*it, 0);
    }
    std::optional<std::string> settingsJson = savesql::optionalText(priorRow, "settings");
    if (const auto it = nextDoc.find("settings"); it != nextDoc.end()) {
        if (it->is_null()) settingsJson = std::nullopt;
        else if (it->is_object()) settingsJson = savejson::stringifyExact(*it, 0);
    }
    const std::string access = nextDoc.contains("access") && nextDoc["access"].is_string()
                                   ? nextDoc["access"].get<std::string>()
                                   : savesql::optionalText(priorRow, "access").value_or("private");
    const std::string graphJson = nextDoc.contains("graph") && nextDoc["graph"].is_object()
                                      ? savejson::stringifyExact(nextDoc["graph"], 0)
                                      : savesql::optionalText(priorRow, "graph").value_or(R"({"nodes":[],"edges":[]})");

    preservePublishedFileBaseline(db, "workflow", docId, priorRow, nextUpdatedAt);

    Statement upd(db, "UPDATE nodetool_workflows SET name = ?, description = ?, tags = ?, settings = ?, "
                      "access = ?, graph = ?, revision = ?, updated_at = ?, last_writer_instance = ?, "
                      "file_hash = NULL, file_error = NULL WHERE id = ? AND user_id = ?");
    upd.text(name);
    if (description) upd.text(*description);
    else upd.cell(nullptr);
    if (tagsJson) upd.text(*tagsJson);
    else upd.cell(nullptr);
    if (settingsJson) upd.text(*settingsJson);
    else upd.cell(nullptr);
    if (!upd.text(access)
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
        innerJson = savejson::stringifyExact(nextDoc["document"], 0);
    } else if (nextDoc.contains("name") || nextDoc.contains("timelineId") || nextDoc.contains("storyboardId")) {
        Ordered clean = Ordered::object();
        for (const auto& [k, v] : nextDoc.items()) {
            if (k == "name" || k == "timelineId" || k == "storyboardId") continue;
            clean[k] = v;
        }
        innerJson = savejson::stringifyExact(clean, 0);
    } else {
        innerJson = savejson::stringifyExact(nextDoc, 0);
    }

    preservePublishedFileBaseline(db, "script", docId, priorRow, nextUpdatedAt);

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
        innerJson = savejson::stringifyExact(nextDoc["document"], 0);
    } else if (nextDoc.contains("name") || nextDoc.contains("timelineId")) {
        Ordered clean = Ordered::object();
        for (const auto& [k, v] : nextDoc.items()) {
            if (k == "name" || k == "timelineId") continue;
            clean[k] = v;
        }
        innerJson = savejson::stringifyExact(clean, 0);
    } else {
        innerJson = savejson::stringifyExact(nextDoc, 0);
    }

    preservePublishedFileBaseline(db, "storyboard", docId, priorRow, nextUpdatedAt);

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

// CPP-126: normalizes authoritative timeline metadata (derived durationMs + integer-rounded fps/width/height)
// BEFORE computing forward/inverse deltas so deltas always match persisted state.
void normalizeTimelineDocForPersistence(const Row& priorRow, Ordered& doc,
                                        std::int64_t& fpsOut, std::int64_t& widthOut,
                                        std::int64_t& heightOut, std::int64_t& durationMsOut) {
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

    fpsOut = positiveIntOr(doc, "fps", priorFps > 0 ? priorFps : 30);
    widthOut = positiveIntOr(doc, "width", priorWidth > 0 ? priorWidth : 1920);
    heightOut = positiveIntOr(doc, "height", priorHeight > 0 ? priorHeight : 1080);

    std::optional<std::int64_t> durationMs = nonNegIntOpt(doc, "durationMs");
    if (!durationMs) durationMs = nonNegIntOpt(doc, "duration_ms");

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

    const Ordered& clipsRoot = (doc.contains("document") && doc["document"].is_object() &&
                                !(doc.contains("clips") && doc["clips"].is_array()))
                                   ? doc["document"]
                                   : doc;
    if (const auto computed = computeClipsDuration(clipsRoot)) {
        durationMs = *computed;
    }
    durationMsOut = durationMs.value_or(priorDurationMs >= 0 ? priorDurationMs : 0);

    if (doc.contains("fps") || priorFps > 0) doc["fps"] = fpsOut;
    if (doc.contains("width") || priorWidth > 0) doc["width"] = widthOut;
    if (doc.contains("height") || priorHeight > 0) doc["height"] = heightOut;
    doc["durationMs"] = durationMsOut;
}

void persistTimelineRow(sqlite3* db, const Row& priorRow, const std::string& userId, const std::string& docId,
                        const Ordered& nextDoc, std::int64_t nextRev, const std::string& nextUpdatedAt,
                        const std::string& actorInstance) {
    const std::string name = nextDoc.contains("name") && nextDoc["name"].is_string()
                                 ? nextDoc["name"].get<std::string>()
                                 : savesql::textOf(priorRow, "name");
    Ordered normalized = nextDoc;
    std::int64_t fps = 30;
    std::int64_t width = 1920;
    std::int64_t height = 1080;
    std::int64_t finalDurationMs = 0;
    normalizeTimelineDocForPersistence(priorRow, normalized, fps, width, height, finalDurationMs);

    std::string innerJson;
    if (normalized.contains("document") && normalized["document"].is_object() &&
        !(normalized.contains("clips") && normalized["clips"].is_array())) {
        innerJson = savejson::stringifyExact(normalized["document"], 0);
    } else {
        Ordered clean = Ordered::object();
        for (const auto& [k, v] : normalized.items()) {
            if (k == "name" || k == "fps" || k == "width" || k == "height" ||
                k == "durationMs" || k == "duration_ms") {
                continue;
            }
            clean[k] = v;
        }
        innerJson = savejson::stringifyExact(clean, 0);
    }

    preservePublishedFileBaseline(db, "timeline", docId, priorRow, nextUpdatedAt);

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

void persistImageDocumentRow(sqlite3* db, const fs::path& database, const Row& priorRow,
                             const std::string& userId, const std::string& docId,
                             const Ordered& nextDoc, std::int64_t nextRev, const std::string& nextUpdatedAt) {
    const std::string serialized = savejson::stringifyExact(nextDoc, 0);
    // Validate sketch constraints (no inline base64 data: URLs, strict ntlayer:<64-hex> blobRefs).
    ExtraDocumentCore validator(ExtraDocumentKind::ImageDocument);
    const auto initRes = validator.init(serialized);
    if (!initRes.ok) {
        mapExtraCoreFailure(initRes);
    }

    // F1b: refuse committing newly introduced dangling ntlayer:<sha256> refs whose blob files are missing.
    std::unordered_set<std::string> nextBlobHashes;
    collectNtLayerHashes(serialized, nextBlobHashes);
    if (!nextBlobHashes.empty()) {
        std::unordered_set<std::string> priorBlobHashes;
        collectNtLayerHashes(savesql::textOf(priorRow, "document"), priorBlobHashes);
        bool hasNewRef = false;
        for (const std::string& hash : nextBlobHashes) {
            if (!priorBlobHashes.contains(hash)) {
                hasNewRef = true;
                break;
            }
        }
        if (hasNewRef) {
            const std::string projectId = store::answeredProject(userId, savesql::textOf(priorRow, "project_id"));
            const auto folder = store::folderOf(db, userId, projectId);
            const fs::path dir = undoBlobDir(folder ? folder->folder : database.parent_path());
            for (const std::string& hash : nextBlobHashes) {
                if (priorBlobHashes.contains(hash)) continue;
                std::error_code ec;
                const auto st = fs::symlink_status(dir / hash, ec);
                if (ec || !fs::is_regular_file(st)) {
                    throw store::refuse(ErrorCode::Validation,
                                        "missing undo blob for ntlayer:" + hash,
                                        {{"code", "missing_undo_blob"}, {"blobHash", hash}});
                }
            }
        }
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

    preservePublishedFileBaseline(db, "image_document", docId, priorRow, nextUpdatedAt);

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

void clearModel3dMetadataSceneIfPresent(sqlite3* db, const Row& priorRow, const std::string& userId,
                                        const std::string& docId) {
    const auto priorMeta = savesql::optionalText(priorRow, "metadata");
    if (!priorMeta || priorMeta->empty()) return;
    Ordered parsed = Ordered::parse(*priorMeta, nullptr, false);
    if (parsed.is_discarded() || !parsed.is_object()) return;
    if (!parsed.contains("scene") && !parsed.contains("model3d_scene")) return;
    parsed.erase("scene");
    parsed.erase("model3d_scene");
    Statement upd(db, "UPDATE nodetool_assets SET metadata = ? WHERE id = ? AND user_id = ?");
    if (!upd.text(savejson::stringifyExact(parsed, 0)).text(docId).text(userId).done()) {
        throw store::refuse(ErrorCode::Internal,
                            std::string("failed clearing stale model3d metadata scene: ") + sqlite3_errmsg(db));
    }
}

void updateModel3dMetadataSceneOnly(sqlite3* db, const Row& priorRow, const std::string& userId,
                                    const std::string& docId, const Ordered& sceneDoc) {
    Ordered meta = Ordered::object();
    if (const auto priorMeta = savesql::optionalText(priorRow, "metadata"); priorMeta && !priorMeta->empty()) {
        Ordered parsed = Ordered::parse(*priorMeta, nullptr, false);
        if (!parsed.is_discarded() && parsed.is_object()) meta = std::move(parsed);
    }
    meta["scene"] = sceneDoc;
    meta.erase("model3d_scene");
    Statement upd(db, "UPDATE nodetool_assets SET metadata = ? WHERE id = ? AND user_id = ?");
    if (!upd.text(savejson::stringifyExact(meta, 0)).text(docId).text(userId).done()) {
        throw store::refuse(ErrorCode::Internal, std::string("failed updating model3d metadata scene: ") + sqlite3_errmsg(db));
    }
}

void persistModel3dMetadataScene(sqlite3* db, const Row& priorRow, const std::string& userId, const std::string& docId,
                                 const Ordered& sceneDoc, std::int64_t nextRev, const std::string& nextUpdatedAt) {
    Ordered meta = Ordered::object();
    if (const auto priorMeta = savesql::optionalText(priorRow, "metadata"); priorMeta && !priorMeta->empty()) {
        Ordered parsed = Ordered::parse(*priorMeta, nullptr, false);
        if (!parsed.is_discarded() && parsed.is_object()) meta = std::move(parsed);
    }
    meta["scene"] = sceneDoc;
    meta.erase("model3d_scene");
    Statement upd(db, "UPDATE nodetool_assets SET metadata = ?, revision = ?, updated_at = ? WHERE id = ? AND user_id = ?");
    if (!upd.text(savejson::stringifyExact(meta, 0)).integer(nextRev).text(nextUpdatedAt).text(docId).text(userId).done()) {
        throw store::refuse(ErrorCode::Internal, std::string("failed updating model3d metadata scene: ") + sqlite3_errmsg(db));
    }
}

struct PublishedBlobs {
    std::optional<std::string> priorBlobHash;
    std::optional<std::string> newBlobHash;
    std::optional<std::string> newGameDraftVersionId;
};

// CPP-55 / CPP-57 / CPP-58 / CPP-64 / CPP-70:
// - Refuses missing required path (Validation) or unavailable folder (Unavailable).
// - Verifies expected prior file hash (`checkExpectHash = true`) so concurrent external edits fail cleanly.
// - For games, publishes immutable `drafts/<newVer>.json` + `draft.json` mirror together.
PublishedBlobs publishAuthoritativeFile(sqlite3* db, const fs::path& database, const FolderRoots& roots,
                                        const std::string& userId, const LoadedDoc& loaded, const std::string& mutationId,
                                        std::string_view bytesToWrite, bool preservePriorBlob, bool storeNewBlob,
                                        std::optional<std::string> expectedPriorHash, bool hasExplicitExpectedHash,
                                        std::optional<filebatch::PreparedBatch>& preparedFiles,
                                        filebatch::StagedRegistry stagedRegistry,
                                        std::shared_ptr<filebatch::Hooks> hooks) {
    const std::string relPath = fileRelPathForAuthoritative(loaded.kind, loaded.row);
    if (relPath.empty()) {
        throw store::refuse(ErrorCode::Validation, loaded.kind + " " + loaded.id + " is missing its required file path");
    }
    const auto folder = resolveDocumentFolder(db, userId, loaded);
    if (!folder) {
        throw store::refuse(ErrorCode::Unavailable, "project folder is unavailable for " + loaded.kind + " " + loaded.id);
    }
    const fs::path target = folder->folder / wire::pathFromUtf8(relPath);
    if (!store::insideFolder(folder->folder, target)) {
        throw store::refuse(ErrorCode::Validation, "target file path escapes project folder");
    }

    std::vector<filebatch::FileOp> fops;
    std::vector<TempStagedFile> stagedKeepAlive;
    PublishedBlobs result;

    std::optional<std::string> priorDiskHash;
    if (hasExplicitExpectedHash) {
        priorDiskHash = std::move(expectedPriorHash);
    } else if (const auto prior = readFileInFolder(folder->folder, relPath)) {
        priorDiskHash = wire::sha256Hex(*prior);
    }

    if (loaded.kind == "game") {
        const std::string root = gameSourceRootOf(loaded.row);
        const std::string draftBaseUpdatedAt = savesql::textOf(loaded.row, "draft_updated_at");
        const std::string baseUpdatedAt = draftBaseUpdatedAt.empty() ? loaded.updatedAt : draftBaseUpdatedAt;
        const std::string newVer = newGameDraftVersionId(bytesToWrite, baseUpdatedAt);
        result.newGameDraftVersionId = newVer;
        const std::string verRel = root + "/drafts/" + newVer + ".json";
        const fs::path verTarget = folder->folder / wire::pathFromUtf8(verRel);
        if (!store::insideFolder(folder->folder, verTarget)) {
            throw store::refuse(ErrorCode::Validation, "game draft version path escapes project folder");
        }
        stagedKeepAlive.push_back(stageBytesInFolder(folder->folder, bytesToWrite));
        filebatch::FileOp verOp;
        verOp.kind = filebatch::FileOp::Kind::Publish;
        verOp.path = verTarget;
        verOp.staged = wire::pathUtf8(stagedKeepAlive.back().path);
        verOp.checkExpectHash = true;
        verOp.expectHash = std::nullopt; // Immutable new draft version must not already exist.
        fops.push_back(std::move(verOp));
    }

    stagedKeepAlive.push_back(stageBytesInFolder(folder->folder, bytesToWrite));
    filebatch::FileOp fop;
    fop.kind = filebatch::FileOp::Kind::Publish;
    fop.path = target;
    fop.staged = wire::pathUtf8(stagedKeepAlive.back().path);
    fop.checkExpectHash = true;
    fop.expectHash = priorDiskHash;
    fops.push_back(std::move(fop));

    auto prepared = filebatch::PreparedBatch::prepare(
        db, database, std::string(filebatch::kLiveFileMutationKind), loaded.id, mutationId, fops, roots,
        userId, std::move(stagedRegistry), std::move(hooks));
    if (auto* err = std::get_if<wire::WireError>(&prepared)) {
        throw Refusal(std::move(*err));
    }
    preparedFiles.emplace(std::get<filebatch::PreparedBatch>(std::move(prepared)));

    // Strictly under FolderLock (held by PreparedBatch) and strictly before apply() overwrites target:
    // preserve prior bytes into .nodetool/undo-blobs/<sha256> and optionally store new snapshot blob.
    if (preservePriorBlob) {
        if (loaded.kind == "game") {
            if (const auto prior = readGameDraftBytes(folder->folder, loaded.row)) {
                result.priorBlobHash = storeUndoBlob(folder->folder, *prior);
            }
        } else if (const auto prior = readFileInFolder(folder->folder, relPath)) {
            result.priorBlobHash = storeUndoBlob(folder->folder, *prior);
        }
    }
    if (storeNewBlob) {
        result.newBlobHash = storeUndoBlob(folder->folder, bytesToWrite);
    }

    if (auto applyErr = preparedFiles->apply()) {
        preparedFiles.reset();
        throw Refusal(std::move(*applyErr));
    }
    return result;
}

void updateAuthoritativeRow(sqlite3* db, const LoadedDoc& loaded, const std::string& userId,
                            std::string_view bytesWritten, std::int64_t nextRev, const std::string& nextUpdatedAt,
                            const std::optional<std::string>& newGameDraftVersionId = std::nullopt) {
    if (loaded.kind == "game") {
        if (newGameDraftVersionId && tableHasColumn(db, "games", "draft_version_id")) {
            Statement upd(db, "UPDATE games SET revision = ?, draft_version_id = ?, draft_updated_at = ?, updated_at = ? "
                              "WHERE id = ? AND user_id = ?");
            if (!upd.integer(nextRev).text(*newGameDraftVersionId).text(nextUpdatedAt).text(nextUpdatedAt)
                     .text(loaded.id).text(userId).done()) {
                throw store::refuse(ErrorCode::Internal, std::string("failed updating game row: ") + sqlite3_errmsg(db));
            }
        } else {
            Statement upd(db, "UPDATE games SET revision = ?, draft_updated_at = ?, updated_at = ? WHERE id = ? AND user_id = ?");
            if (!upd.integer(nextRev).text(nextUpdatedAt).text(nextUpdatedAt).text(loaded.id).text(userId).done()) {
                throw store::refuse(ErrorCode::Internal, std::string("failed updating game row: ") + sqlite3_errmsg(db));
            }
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

void persistColumnDocumentRow(sqlite3* db, const fs::path& database, const LoadedDoc& loaded,
                              const std::string& userId, const std::string& nextDocJson, std::int64_t nextRev,
                              const std::string& nextUpdatedAt, const std::string& actorInstance) {
    if (loaded.kind == "workflow") {
        const Ordered parsed = parseOrderedStrictOrCorrupt(nextDocJson, "workflow document");
        if (!parsed.is_object()) {
            throw store::refuse(ErrorCode::Validation, "workflow document must be a JSON object");
        }
        persistWorkflowRow(db, loaded.row, userId, loaded.id, parsed, nextRev, nextUpdatedAt, actorInstance);
        return;
    }
    if (loaded.kind == "script") {
        const Ordered parsed = parseOrderedStrictOrCorrupt(nextDocJson, "script document");
        if (!parsed.is_object()) {
            throw store::refuse(ErrorCode::Validation, "script document must be a JSON object");
        }
        persistScriptRow(db, loaded.row, userId, loaded.id, parsed, nextRev, nextUpdatedAt);
        return;
    }
    if (loaded.kind == "storyboard") {
        const Ordered parsed = parseOrderedStrictOrCorrupt(nextDocJson, "storyboard document");
        if (!parsed.is_object()) {
            throw store::refuse(ErrorCode::Validation, "storyboard document must be a JSON object");
        }
        persistStoryboardRow(db, loaded.row, userId, loaded.id, parsed, nextRev, nextUpdatedAt);
        return;
    }
    if (loaded.kind == "timeline") {
        const Ordered parsed = parseOrderedStrictOrCorrupt(nextDocJson, "timeline document");
        if (!parsed.is_object()) {
            throw store::refuse(ErrorCode::Validation, "timeline document must be a JSON object");
        }
        persistTimelineRow(db, loaded.row, userId, loaded.id, parsed, nextRev, nextUpdatedAt, actorInstance);
        return;
    }
    if (loaded.kind == "image_document") {
        const Ordered parsed = parseOrderedStrictOrCorrupt(nextDocJson, "image_document document");
        if (!parsed.is_object()) {
            throw store::refuse(ErrorCode::Validation, "image_document document must be a JSON object");
        }
        persistImageDocumentRow(db, database, loaded.row, userId, loaded.id, parsed, nextRev, nextUpdatedAt);
        return;
    }
    // CPP-125: persist row-backed metadata columns for application (name, description) and jsscript (name).
    if (loaded.kind == "application") {
        const Ordered parsed = parseOrderedStrictOrCorrupt(nextDocJson, "application document");
        if (!parsed.is_object()) {
            throw store::refuse(ErrorCode::Validation, "application document must be a JSON object");
        }
        const std::string name = (parsed.contains("name") && parsed["name"].is_string())
                                     ? parsed["name"].get<std::string>()
                                     : savesql::textOf(loaded.row, "name");
        std::optional<std::string> description = savesql::optionalText(loaded.row, "description");
        if (const auto it = parsed.find("description"); it != parsed.end()) {
            if (it->is_null()) description = std::nullopt;
            else if (it->is_string()) description = it->get<std::string>();
        }
        preservePublishedFileBaseline(db, "application", loaded.id, loaded.row, nextUpdatedAt);
        Statement upd(db, "UPDATE applications SET name = ?, description = ?, document = ?, revision = ?, "
                          "updated_at = ?, file_hash = NULL, file_error = NULL WHERE id = ? AND user_id = ?");
        upd.text(name);
        if (description) upd.text(*description);
        else upd.cell(nullptr);
        if (!upd.text(nextDocJson).integer(nextRev).text(nextUpdatedAt).text(loaded.id).text(userId).done()) {
            throw store::refuse(ErrorCode::Internal, std::string("failed updating application row: ") + sqlite3_errmsg(db));
        }
        syncDocumentAssetRefs(db, loaded.kind, loaded.id, nextDocJson, nextUpdatedAt);
        return;
    }
    if (loaded.kind == "jsscript") {
        const Ordered parsed = parseOrderedStrictOrCorrupt(nextDocJson, "jsscript document");
        if (!parsed.is_object()) {
            throw store::refuse(ErrorCode::Validation, "jsscript document must be a JSON object");
        }
        const std::string name = (parsed.contains("name") && parsed["name"].is_string())
                                     ? parsed["name"].get<std::string>()
                                     : savesql::textOf(loaded.row, "name");
        preservePublishedFileBaseline(db, "jsscript", loaded.id, loaded.row, nextUpdatedAt);
        Statement upd(db, "UPDATE js_scripts SET name = ?, document = ?, revision = ?, "
                          "updated_at = ?, file_hash = NULL, file_error = NULL WHERE id = ? AND user_id = ?");
        if (!upd.text(name).text(nextDocJson).integer(nextRev).text(nextUpdatedAt).text(loaded.id).text(userId).done()) {
            throw store::refuse(ErrorCode::Internal, std::string("failed updating jsscript row: ") + sqlite3_errmsg(db));
        }
        syncDocumentAssetRefs(db, loaded.kind, loaded.id, nextDocJson, nextUpdatedAt);
        return;
    }
    preservePublishedFileBaseline(db, loaded.kind, loaded.id, loaded.row, nextUpdatedAt);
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
                                      std::string_view transitionType,
                                      std::optional<std::int64_t> rebasedFrom = std::nullopt,
                                      bool forceDeltaOmitted = false) {
    BuiltMutationReply built;
    const std::size_t deltaBytes = rawDeltaJson ? rawDeltaJson->size() : 0U;
    const bool inlineOmitted = forceDeltaOmitted || (rawDeltaJson.has_value() && deltaBytes > kMaxInlineDeltaBytes);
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
    if (forceDeltaOmitted) {
        outcome["deltaOmitted"] = true;
        replay["deltaOmitted"] = true;
    } else if (rawDeltaJson) {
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
    ev.transitionType = std::string(transitionType);
    ev.history = history;
    if (forceDeltaOmitted) {
        ev.deltaOmitted = true;
    } else if (rawDeltaJson) {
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
    std::string body = savejson::stringifyExact(out, 0);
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
            // CPP-131: enforce strict unit-step transitions (rev == expectedBase + 1).
            const auto expectedNext = store::tryNextRevision(expectedBase);
            if (!expectedNext || baseRev != expectedBase || rev != *expectedNext || omitted || !rawDelta) {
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
        // CPP-131: enforce strict unit-step transitions (rev == expectedBase + 1).
        const auto expectedNext = store::tryNextRevision(expectedBase);
        if (!expectedNext || baseRev != expectedBase || rev != *expectedNext || omitted || !rawDelta || rawDelta->empty()) {
            return false;
        }
        Ordered parsedDelta = Ordered::parse(*rawDelta, nullptr, false);
        if (parsedDelta.is_discarded() || !parsedDelta.is_object()) {
            return false;
        }
        // CPP-126: derived `durationMs` updated alongside clip changes does not make a clip delta Global
        // when deciding whether an independent marker op can rebase across it.
        if (auto mIt = parsedDelta.find("metadata"); mIt != parsedDelta.end() && mIt->is_object()) {
            const bool hasClips =
                (parsedDelta.contains("removed") && parsedDelta["removed"].is_array() && !parsedDelta["removed"].empty()) ||
                (parsedDelta.contains("inserted") && parsedDelta["inserted"].is_array() && !parsedDelta["inserted"].empty()) ||
                (parsedDelta.contains("clipOrder") && parsedDelta["clipOrder"].is_array() && !parsedDelta["clipOrder"].empty()) ||
                parsedDelta.contains("clipsPresent");
            if (hasClips) {
                Ordered metaCopy = *mIt;
                if (auto sIt = metaCopy.find("set"); sIt != metaCopy.end() && sIt->is_object()) {
                    sIt->erase("durationMs");
                }
                if (auto uIt = metaCopy.find("unset"); uIt != metaCopy.end() && uIt->is_array()) {
                    Ordered filtered = Ordered::array();
                    for (const auto& item : *uIt) {
                        if (!item.is_string() || item.get_ref<const std::string&>() != "durationMs") {
                            filtered.push_back(item);
                        }
                    }
                    *uIt = std::move(filtered);
                }
                const bool setEmpty = !metaCopy.contains("set") || (metaCopy["set"].is_object() && metaCopy["set"].empty());
                const bool unsetEmpty = !metaCopy.contains("unset") || (metaCopy["unset"].is_array() && metaCopy["unset"].empty());
                if (setEmpty && unsetEmpty) {
                    parsedDelta.erase("metadata");
                }
            }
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
                                  bool& model3dFileIsJsonOut,
                                  std::optional<std::string>* baseFileHashOut = nullptr) {
    model3dFileIsJsonOut = false;
    if (baseFileHashOut != nullptr) baseFileHashOut->reset();
    if (loaded.kind == "image_document") {
        return savesql::textOf(loaded.row, "document");
    }
    // CPP-125: hydrate row-backed metadata columns so edits and undo restore authoritative name/description.
    if (loaded.kind == "application" || loaded.kind == "jsscript") {
        const std::string raw = savesql::textOf(loaded.row, "document");
        Ordered doc = raw.empty() ? Ordered::object()
                                  : parseOrderedStrictOrCorrupt(raw, loaded.kind + " " + loaded.id + " document column");
        if (!doc.is_object()) {
            throw store::refuse(ErrorCode::Corrupt, loaded.kind + " " + loaded.id + " document column must be a JSON object");
        }
        doc["name"] = savesql::textOf(loaded.row, "name");
        if (loaded.kind == "application") {
            if (const auto desc = savesql::optionalText(loaded.row, "description")) {
                doc["description"] = *desc;
            } else {
                doc["description"] = nullptr;
            }
        }
        return savejson::stringifyExact(doc, 0);
    }
    if (loaded.kind == "game") {
        const auto folder = resolveDocumentFolder(db, userId, loaded);
        if (!folder) {
            throw store::refuse(ErrorCode::Unavailable, "game " + loaded.id + " workspace folder is unavailable");
        }
        const std::string mirrorRel = fileRelPathForAuthoritative(loaded.kind, loaded.row);
        if (baseFileHashOut != nullptr) {
            if (const auto mirrorBytes = readFileInFolder(folder->folder, mirrorRel)) {
                *baseFileHashOut = wire::sha256Hex(*mirrorBytes);
            }
        }
        if (const auto bytes = readGameDraftBytes(folder->folder, loaded.row); bytes && !bytes->empty()) {
            return *bytes;
        }
        return {};
    }
    if (loaded.kind == "text-document") {
        const std::string rel = fileRelPathForAuthoritative(loaded.kind, loaded.row);
        if (baseFileHashOut != nullptr) {
            if (const auto bytes = readProjectFileBytes(db, userId, loaded, rel)) {
                *baseFileHashOut = wire::sha256Hex(*bytes);
            }
        }
        return savejson::stringifyExact(documentPayloadOf(db, userId, loaded), 0);
    }
    if (loaded.kind == "model3d") {
        const std::string rel = fileRelPathForAuthoritative(loaded.kind, loaded.row);
        const auto bytes = readProjectFileBytes(db, userId, loaded, rel);
        if (!bytes || bytes->empty()) {
            model3dFileIsJsonOut = true;
            return {};
        }
        if (looksLikeJsonObjectBytes(*bytes)) {
            const std::string_view jsonView = stripOptionalUtf8Bom(*bytes);
            Ordered parsed;
            std::string parseErr;
            if (savejson::parseStrict(jsonView, parsed, parseErr) && parsed.is_object()) {
                model3dFileIsJsonOut = true;
                if (baseFileHashOut != nullptr) *baseFileHashOut = wire::sha256Hex(*bytes);
                return std::string(jsonView);
            }
        }
        if (const auto metaText = savesql::optionalText(loaded.row, "metadata"); metaText && !metaText->empty()) {
            const Ordered meta = parseOrderedStrictOrCorrupt(*metaText, "model3d " + loaded.id + " metadata column");
            if (meta.is_object()) {
                if (meta.contains("scene") && meta["scene"].is_object()) {
                    return savejson::stringifyExact(meta["scene"], 0);
                }
                if (meta.contains("model3d_scene") && meta["model3d_scene"].is_object()) {
                    return savejson::stringifyExact(meta["model3d_scene"], 0);
                }
            }
        }
        return {};
    }
    return {};
}

void persistExtraCoreDocument(sqlite3* db, const fs::path& database, const FolderRoots& roots,
                              const std::string& userId, const LoadedDoc& loaded, const std::string& mutationId,
                              const std::string& actorInstance, ExtraDocumentKind extraKind, const Ordered& nextDoc,
                              bool model3dFileIsJson, const std::optional<std::string>& baseFileHash,
                              std::int64_t nextRev, const std::string& nextUpdatedAt,
                              std::optional<filebatch::PreparedBatch>& preparedFiles,
                              filebatch::StagedRegistry stagedRegistry,
                              std::shared_ptr<filebatch::Hooks> hooks) {
    switch (extraKind) {
        case ExtraDocumentKind::ImageDocument:
            persistImageDocumentRow(db, database, loaded.row, userId, loaded.id, nextDoc, nextRev, nextUpdatedAt);
            return;
        case ExtraDocumentKind::Application:
        case ExtraDocumentKind::JsScript:
            persistColumnDocumentRow(db, database, loaded, userId, savejson::stringifyExact(nextDoc, 0), nextRev, nextUpdatedAt, actorInstance);
            return;
        case ExtraDocumentKind::Game: {
            const std::string bytes = savejson::stringifyExact(nextDoc, 0);
            const auto pub = publishAuthoritativeFile(db, database, roots, userId, loaded, mutationId, bytes, true, false,
                                                      baseFileHash, true,
                                                      preparedFiles, std::move(stagedRegistry), std::move(hooks));
            updateAuthoritativeRow(db, loaded, userId, bytes, nextRev, nextUpdatedAt, pub.newGameDraftVersionId);
            return;
        }
        case ExtraDocumentKind::TextDocument: {
            const std::string text = (nextDoc.contains("content") && nextDoc["content"].is_string())
                                         ? nextDoc["content"].get<std::string>()
                                         : nextDoc.value("text", std::string{});
            (void)publishAuthoritativeFile(db, database, roots, userId, loaded, mutationId, text, false, false,
                                           baseFileHash, true,
                                           preparedFiles, std::move(stagedRegistry), std::move(hooks));
            updateAuthoritativeRow(db, loaded, userId, text, nextRev, nextUpdatedAt);
            return;
        }
        case ExtraDocumentKind::Model3d: {
            if (model3dFileIsJson) {
                const std::string bytes = savejson::stringifyExact(nextDoc, 0);
                (void)publishAuthoritativeFile(db, database, roots, userId, loaded, mutationId, bytes, true, false,
                                               baseFileHash, true,
                                               preparedFiles, std::move(stagedRegistry), std::move(hooks));
                updateAuthoritativeRow(db, loaded, userId, bytes, nextRev, nextUpdatedAt);
                clearModel3dMetadataSceneIfPresent(db, loaded.row, userId, loaded.id);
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
        contractsJson = savejson::stringifyExact(*cIt, 0);
    }

    std::string opOrOpsJson;
    Ordered opOrOpsOrdered;
    Json hashFields;
    // CPP-143 / BE-46: prefer raw UTF-8 JSON from frame.payload or opJson/opsJson to preserve key order
    // and bypass the 1 MiB header limit; fall back to params.op / params.ops for compatibility.
    if (!isBatch) {
        if (!request.binaryPayload.empty()) {
            opOrOpsOrdered = parseOrderedStrictOrCorrupt(request.binaryPayload, "documents.applyOp payload");
            if (!opOrOpsOrdered.is_object()) {
                throw store::refuse(ErrorCode::Validation, "documents.applyOp payload must be a JSON object");
            }
            opOrOpsJson = savejson::stringifyExact(opOrOpsOrdered, 0);
        } else if (const auto rawIt = body.find("opJson"); rawIt != body.end() && rawIt->is_string()) {
            opOrOpsOrdered = parseOrderedStrictOrCorrupt(rawIt->get_ref<const std::string&>(), "documents.applyOp opJson");
            if (!opOrOpsOrdered.is_object()) {
                throw store::refuse(ErrorCode::Validation, "documents.applyOp opJson must be a JSON object");
            }
            opOrOpsJson = savejson::stringifyExact(opOrOpsOrdered, 0);
        } else {
            const auto opIt = body.find("op");
            if (opIt == body.end() || !opIt->is_object()) {
                throw store::refuse(ErrorCode::Validation, "documents.applyOp requires an op object");
            }
            opOrOpsOrdered = *opIt;
            opOrOpsJson = savejson::stringifyExact(opOrOpsOrdered, 0);
        }
        hashFields = {
            {"method", "applyOp"},
            {"kind", std::string(kind)},
            {"id", reqId},
            {"op", Json::parse(opOrOpsJson)},
            {"idSeed", idSeed},
            {"label", label},
            {"groupId", groupId},
            {"allowIndependent", allowIndependent},
            {"requiresMutationId", requiresMutationId},
        };
    } else {
        if (!request.binaryPayload.empty()) {
            opOrOpsOrdered = parseOrderedStrictOrCorrupt(request.binaryPayload, "documents.applyBatch payload");
            if (!opOrOpsOrdered.is_array() || opOrOpsOrdered.empty() || opOrOpsOrdered.size() > kMaxBatchOps) {
                throw store::refuse(ErrorCode::Validation, "documents.applyBatch requires between 1 and 64 operations");
            }
            opOrOpsJson = savejson::stringifyExact(opOrOpsOrdered, 0);
        } else if (const auto rawIt = body.find("opsJson"); rawIt != body.end() && rawIt->is_string()) {
            opOrOpsOrdered = parseOrderedStrictOrCorrupt(rawIt->get_ref<const std::string&>(), "documents.applyBatch opsJson");
            if (!opOrOpsOrdered.is_array() || opOrOpsOrdered.empty() || opOrOpsOrdered.size() > kMaxBatchOps) {
                throw store::refuse(ErrorCode::Validation, "documents.applyBatch requires between 1 and 64 operations");
            }
            opOrOpsJson = savejson::stringifyExact(opOrOpsOrdered, 0);
        } else {
            const auto opsIt = body.find("ops");
            if (opsIt == body.end() || !opsIt->is_array() || opsIt->empty() || opsIt->size() > kMaxBatchOps) {
                throw store::refuse(ErrorCode::Validation, "documents.applyBatch requires between 1 and 64 operations");
            }
            opOrOpsOrdered = *opsIt;
            opOrOpsJson = savejson::stringifyExact(opOrOpsOrdered, 0);
        }
        hashFields = {
            {"method", "applyBatch"},
            {"kind", std::string(kind)},
            {"id", reqId},
            {"ops", Json::parse(opOrOpsJson)},
            {"idSeed", idSeed},
            {"label", label},
            {"groupId", groupId},
        };
    }
    // CPP-132: include canonical nodeTypeContracts in workflow op/batch request hashes.
    if (kind == "workflow" && !contractsJson.empty()) {
        hashFields["nodeTypeContracts"] = Json::parse(contractsJson);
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
                canRebaseTimelineIndependent(db, loaded, expectedRevision, opOrOpsOrdered)) {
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

        const std::int64_t nextRev = checkedNextRevision(loaded.revision);
        const std::string nextUpdatedAt = store::nextIsoAfter(loaded.updatedAt);
        std::string forwardDelta;
        std::string inverseDelta;
        bool changed = true;
        std::optional<Json> idMap;
        Ordered beforeDocStorage;
        Ordered afterDocStorage;
        const Ordered* beforeDocForCoalesce = nullptr;
        const Ordered* afterDocForCoalesce = nullptr;

        if (kind == "workflow") {
            const Ordered currentDoc = documentPayloadOf(db, request.userId, loaded);
            workflow_core core;
            const auto initRes = core.init(savejson::stringifyExact(currentDoc, 0));
            if (!initRes.ok) {
                throw store::refuse(ErrorCode::Corrupt, "failed initializing workflow core: " + initRes.errorMessage);
            }
            beforeDocStorage = core.document();
            const auto res = isBatch ? core.applyBatch(opOrOpsJson, idSeed, contractsJson)
                                     : core.applyOp(opOrOpsJson, idSeed, 0, contractsJson);
            if (!res.ok) {
                mapWorkflowCoreFailure(res);
            }
            changed = res.changed;
            forwardDelta = savejson::stringifyExact(res.delta, 0);
            inverseDelta = savejson::stringifyExact(res.inverseDelta, 0);
            if (res.idMap.is_object() && !res.idMap.empty()) {
                idMap = Json::parse(savejson::stringifyExact(res.idMap, 0));
            }
            afterDocStorage = res.document;
            if (changed) {
                beforeDocForCoalesce = &beforeDocStorage;
                afterDocForCoalesce = &afterDocStorage;
                persistWorkflowRow(db, loaded.row, request.userId, loaded.id, res.document, nextRev, nextUpdatedAt, actorInstance);
            }
        } else if (kind == "script") {
            const Ordered currentDoc = documentPayloadOf(db, request.userId, loaded);
            const Ordered env = buildCoreEnvelope(loaded, currentDoc);
            script_core core;
            const auto initRes = core.init(savejson::stringifyExact(env, 0));
            if (!initRes.ok) {
                throw store::refuse(ErrorCode::Corrupt, "failed initializing script core: " + initRes.errorMessage);
            }
            beforeDocStorage = core.document();
            const auto res = isBatch ? core.applyBatch(opOrOpsJson, idSeed)
                                     : core.applyOp(opOrOpsJson, idSeed, 0);
            if (!res.ok) {
                mapScriptCoreFailure(res);
            }
            changed = res.changed;
            forwardDelta = savejson::stringifyExact(res.delta, 0);
            inverseDelta = savejson::stringifyExact(res.inverseDelta, 0);
            if (res.idMap.is_object() && !res.idMap.empty()) {
                idMap = Json::parse(savejson::stringifyExact(res.idMap, 0));
            }
            afterDocStorage = res.document;
            if (changed) {
                beforeDocForCoalesce = &beforeDocStorage;
                afterDocForCoalesce = &afterDocStorage;
                persistScriptRow(db, loaded.row, request.userId, loaded.id, res.document, nextRev, nextUpdatedAt);
            }
        } else if (kind == "storyboard") {
            const Ordered currentDoc = documentPayloadOf(db, request.userId, loaded);
            const Ordered env = buildCoreEnvelope(loaded, currentDoc);
            storyboard_core core;
            const auto initRes = core.init(savejson::stringifyExact(env, 0));
            if (!initRes.ok) {
                throw store::refuse(ErrorCode::Corrupt, "failed initializing storyboard core: " + initRes.errorMessage);
            }
            beforeDocStorage = core.document();
            const auto res = isBatch ? core.applyBatch(opOrOpsJson, idSeed)
                                     : core.applyOp(opOrOpsJson, idSeed, 0);
            if (!res.ok) {
                mapStoryboardCoreFailure(res);
            }
            changed = res.changed;
            forwardDelta = savejson::stringifyExact(res.delta, 0);
            inverseDelta = savejson::stringifyExact(res.inverseDelta, 0);
            if (res.idMap.is_object() && !res.idMap.empty()) {
                idMap = Json::parse(savejson::stringifyExact(res.idMap, 0));
            }
            afterDocStorage = res.document;
            if (changed) {
                beforeDocForCoalesce = &beforeDocStorage;
                afterDocForCoalesce = &afterDocStorage;
                persistStoryboardRow(db, loaded.row, request.userId, loaded.id, res.document, nextRev, nextUpdatedAt);
            }
        } else if (kind == "timeline") {
            beforeDocStorage = documentPayloadOf(db, request.userId, loaded);
            timeline_core core;
            const auto initRes = core.init(savejson::stringifyExact(beforeDocStorage, 0));
            if (!initRes.ok) {
                throw store::refuse(ErrorCode::Corrupt, "failed initializing timeline core: " + initRes.errorMessage);
            }
            const auto res = isBatch ? core.applyBatch(opOrOpsJson, idSeed)
                                     : core.applyOp(opOrOpsJson, idSeed, 0);
            if (!res.ok) {
                mapTimelineCoreFailure(res);
            }
            changed = res.changed;
            if (res.idMap.is_object() && !res.idMap.empty()) {
                idMap = Json::parse(savejson::stringifyExact(res.idMap, 0));
            }
            afterDocStorage = res.document;
            if (changed) {
                // CPP-126: normalize authoritative timeline metadata BEFORE computing forward/inverse deltas.
                std::int64_t normFps = 0, normW = 0, normH = 0, normDur = 0;
                normalizeTimelineDocForPersistence(loaded.row, afterDocStorage, normFps, normW, normH, normDur);
                forwardDelta = savejson::stringifyExact(timeline_core::computeDelta(beforeDocStorage, afterDocStorage, false), 0);
                inverseDelta = savejson::stringifyExact(timeline_core::computeDelta(afterDocStorage, beforeDocStorage, false), 0);
                beforeDocForCoalesce = &beforeDocStorage;
                afterDocForCoalesce = &afterDocStorage;
                persistTimelineRow(db, loaded.row, request.userId, loaded.id, afterDocStorage, nextRev, nextUpdatedAt, actorInstance);
            }
        } else if (const auto extraKind = nodetool::document_cores::extras::parseExtraDocumentKind(kind)) {
            bool model3dFileIsJson = false;
            std::optional<std::string> baseFileHash;
            const std::string initJson = loadExtraCoreInitJson(db, request.userId, loaded, model3dFileIsJson, &baseFileHash);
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
            changed = res.changed;
            if (changed) {
                forwardDelta = savejson::stringifyExact(res.delta, 0);
                inverseDelta = savejson::stringifyExact(res.inverseDelta, 0);
            } else {
                forwardDelta = emptyExtraDeltaJson(*extraKind);
                inverseDelta = forwardDelta;
            }
            if (res.idMap.is_object() && !res.idMap.empty()) {
                idMap = Json::parse(savejson::stringifyExact(res.idMap, 0));
            }
            afterDocStorage = res.document;
            if (changed) {
                beforeDocForCoalesce = &beforeDocStorage;
                afterDocForCoalesce = &afterDocStorage;
                persistExtraCoreDocument(db, database, roots, request.userId, loaded, mutationId, actorInstance,
                                         *extraKind, afterDocStorage, model3dFileIsJson, baseFileHash,
                                         nextRev, nextUpdatedAt, preparedFiles, std::move(stagedRegistry), hooks);
            }
        } else {
            throw store::refuse(ErrorCode::Unsupported, "unknown live document kind: " + std::string(kind));
        }

        // CPP-127: idempotent no-op outcome — do not advance revision or emit unreachable ChangeEvent.
        if (!changed) {
            const Json history = queryHistorySummaryImpl(db, kind, loaded.id);
            Json outcome = {
                {"kind", loaded.kind},
                {"id", loaded.id},
                {"baseRevision", loaded.revision},
                {"revision", loaded.revision},
                {"updatedAt", loaded.updatedAt},
                {"changed", false},
                {"history", history},
                {"replayed", false},
            };
            if (rebasedFrom) outcome["rebasedFrom"] = *rebasedFrom;
            if (idMap && idMap->is_object() && !idMap->empty()) outcome["idMap"] = *idMap;
            recordLiveMutation(db, kind, loaded.id, mutationId, loaded.revision, loaded.updatedAt,
                               loaded.schemaVersion, requestHash, outcome, store::nowIso());
            std::string payload = outcome.dump();
            if (payload.size() > request.maxReplyBytes) {
                throw store::refuse(ErrorCode::TooLarge, "mutation reply exceeds payload limit", {{"limit", request.maxReplyBytes}});
            }
            if (!tx.commit()) {
                throw store::refuse(ErrorCode::Internal, "documents live no-op commit failed: " + tx.commitError().message);
            }
            committed = true;
            RowWriteOutcome out;
            out.result = "{}";
            out.payload = std::move(payload);
            return out;
        }

        const bool deltaOmitted = forwardDelta.size() > kMaxInlineDeltaBytes;
        const UndoPruneResult prunedUndo = pushUndoEntry(
            db, database, loaded.projectId, kind, loaded.id, request.userId, request.userId, actorInstance, mutationId,
            loaded.revision, nextRev, label, groupId, "delta", forwardDelta, inverseDelta, nextUpdatedAt,
            beforeDocForCoalesce, afterDocForCoalesce);
        appendRevisionDelta(db, kind, loaded.id, request.userId, loaded.revision, nextRev, "apply",
                            mutationId, actorInstance, forwardDelta, deltaOmitted, forwardDelta.size(), nextUpdatedAt);

        const Json history = queryHistorySummaryImpl(db, kind, loaded.id);
        auto built = buildMutationReply(loaded, nextRev, nextUpdatedAt, mutationId, actorInstance,
                                        request.userId, forwardDelta, history, idMap, "apply", rebasedFrom);
        recordLiveMutation(db, kind, loaded.id, mutationId, nextRev, nextUpdatedAt, loaded.schemaVersion,
                           requestHash, built.replayOutcome, nextUpdatedAt);

        if (preparedFiles) {
            insertLiveFileMutationMarker(db, loaded.id, mutationId, nextUpdatedAt);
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
        if (prunedUndo.mayAffectBlobs()) {
            (void)sweepUnreferencedUndoBlobs(db, database, request.userId, loaded.projectId, false,
                                             prunedUndo.candidateBlobHashes);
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

        const std::int64_t nextRev = checkedNextRevision(loaded.revision);
        const std::string nextUpdatedAt = store::nextIsoAfter(loaded.updatedAt);
        std::string beforeTextStorage;
        std::string afterTextStorage;
        const std::string* beforeTextForCoalesce = nullptr;
        const std::string* afterTextForCoalesce = nullptr;
        std::string effectiveForwardPayload = forwardPayload;
        std::string effectiveInversePayload = inversePayload;

        const auto formatSnapshotPayload = [](std::string_view origPayload, const std::string& actualHash) -> std::string {
            if (isLowerHex64(origPayload)) return actualHash;
            Json parsed = Json::parse(origPayload, nullptr, false);
            if (parsed.is_object()) {
                parsed["sha256"] = actualHash;
                return parsed.dump();
            }
            return actualHash;
        };

        if (isFileAuthoritativeKind(kind)) {
            const std::string relPath = fileRelPathForAuthoritative(kind, loaded.row);
            const auto folder = resolveDocumentFolder(db, request.userId, loaded);
            if (!folder) {
                throw store::refuse(ErrorCode::Unavailable, "project folder is unavailable for " + loaded.kind + " " + loaded.id);
            }
            if (relPath.empty()) {
                throw store::refuse(ErrorCode::Validation, loaded.kind + " " + loaded.id + " is missing its required file path");
            }
            std::string bytesToWrite;
            bool model3dMetaOnly = false;
            bool hasExplicitBaseHash = false;
            std::optional<std::string> baseFileHash;

            if (!request.binaryPayload.empty()) {
                if (kind == "text-document") {
                    if (const auto prior = readFileInFolder(folder->folder, relPath)) {
                        beforeTextStorage = *prior;
                        baseFileHash = wire::sha256Hex(*prior);
                    }
                    hasExplicitBaseHash = true;
                    afterTextStorage = request.binaryPayload;
                    beforeTextForCoalesce = &beforeTextStorage;
                    afterTextForCoalesce = &afterTextStorage;
                }
                bytesToWrite = request.binaryPayload;
            } else if (nextDocJson) {
                if (kind == "text-document") {
                    if (const auto prior = readFileInFolder(folder->folder, relPath)) {
                        beforeTextStorage = *prior;
                        baseFileHash = wire::sha256Hex(*prior);
                    }
                    hasExplicitBaseHash = true;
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
                } else if (kind == "model3d") {
                    bool model3dFileIsJson = false;
                    (void)loadExtraCoreInitJson(db, request.userId, loaded, model3dFileIsJson, &baseFileHash);
                    if (!model3dFileIsJson) {
                        model3dMetaOnly = true;
                        const Ordered parsed = parseOrderedStrictOrCorrupt(*nextDocJson, "model3d nextDocumentJson");
                        if (!parsed.is_object()) {
                            throw store::refuse(ErrorCode::Validation, "nextDocumentJson must be a JSON object");
                        }
                        persistModel3dMetadataScene(db, loaded.row, request.userId, loaded.id, parsed, nextRev, nextUpdatedAt);
                    } else {
                        hasExplicitBaseHash = true;
                        bytesToWrite = *nextDocJson;
                    }
                } else {
                    if (const auto prior = readFileInFolder(folder->folder, relPath)) {
                        baseFileHash = wire::sha256Hex(*prior);
                    }
                    hasExplicitBaseHash = true;
                    bytesToWrite = *nextDocJson;
                }
            } else if (payloadFormat == "patch") {
                if (kind == "text-document") {
                    if (const auto prior = readFileInFolder(folder->folder, relPath)) {
                        beforeTextStorage = *prior;
                        baseFileHash = wire::sha256Hex(*prior);
                    }
                    hasExplicitBaseHash = true;
                    bytesToWrite = applyTextPatchPayload(beforeTextStorage, forwardPayload);
                    afterTextStorage = bytesToWrite;
                    beforeTextForCoalesce = &beforeTextStorage;
                    afterTextForCoalesce = &afterTextStorage;
                } else if (kind == "model3d") {
                    // CPP-54: patch the actual scene JSON, never the display envelope over a binary GLB!
                    bool model3dFileIsJson = false;
                    const std::string initJson = loadExtraCoreInitJson(db, request.userId, loaded, model3dFileIsJson, &baseFileHash);
                    const Ordered currentScene = initJson.empty() ? Ordered::object()
                                                                  : parseOrderedStrictOrCorrupt(initJson, "model3d scene");
                    const Ordered patched = applyJsonPatchPayload(currentScene, forwardPayload);
                    if (!model3dFileIsJson) {
                        model3dMetaOnly = true;
                        persistModel3dMetadataScene(db, loaded.row, request.userId, loaded.id, patched, nextRev, nextUpdatedAt);
                    } else {
                        hasExplicitBaseHash = true;
                        bytesToWrite = savejson::stringifyExact(patched, 0);
                    }
                } else {
                    if (const auto prior = readFileInFolder(folder->folder, relPath)) {
                        baseFileHash = wire::sha256Hex(*prior);
                    }
                    hasExplicitBaseHash = true;
                    const Ordered currentDoc = documentPayloadOf(db, request.userId, loaded);
                    const Ordered patched = applyJsonPatchPayload(currentDoc, forwardPayload);
                    bytesToWrite = savejson::stringifyExact(patched, 0);
                }
            } else {
                const auto blobHash = extractSnapshotBlobHash(forwardPayload);
                if (!blobHash) {
                    throw store::refuse(ErrorCode::Validation, "commitPatch requires fileBytes, nextDocumentJson, or valid snapshot_ref hash");
                }
                const auto blobBytes = loadUndoBlob(folder->folder, *blobHash);
                if (!blobBytes) {
                    throw store::refuse(ErrorCode::NotFound, "snapshot blob " + *blobHash + " not found");
                }
                if (const auto prior = readFileInFolder(folder->folder, relPath)) {
                    baseFileHash = wire::sha256Hex(*prior);
                }
                hasExplicitBaseHash = true;
                bytesToWrite = *blobBytes;
            }

            if (!model3dMetaOnly) {
                const bool preservePriorBlob = (kind == "model3d" || kind == "game" || payloadFormat == "snapshot_ref");
                const bool storeNewBlob = (payloadFormat == "snapshot_ref");
                const auto pub = publishAuthoritativeFile(db, database, roots, request.userId, loaded, mutationId, bytesToWrite,
                                                          preservePriorBlob, storeNewBlob, baseFileHash, hasExplicitBaseHash,
                                                          preparedFiles, std::move(stagedRegistry), hooks);
                // CPP-70: persist the exact stored blob digests for snapshot_ref history entries.
                if (payloadFormat == "snapshot_ref") {
                    if (pub.priorBlobHash) effectiveInversePayload = formatSnapshotPayload(inversePayload, *pub.priorBlobHash);
                    if (pub.newBlobHash) effectiveForwardPayload = formatSnapshotPayload(forwardPayload, *pub.newBlobHash);
                }
                updateAuthoritativeRow(db, loaded, request.userId, bytesToWrite, nextRev, nextUpdatedAt, pub.newGameDraftVersionId);
                if (kind == "model3d") {
                    if (looksLikeJsonObjectBytes(bytesToWrite)) {
                        clearModel3dMetadataSceneIfPresent(db, loaded.row, request.userId, loaded.id);
                    } else if (nextDocJson) {
                        const Ordered parsed = parseOrderedStrictOrCorrupt(*nextDocJson, "model3d nextDocumentJson");
                        if (!parsed.is_object()) {
                            throw store::refuse(ErrorCode::Validation, "nextDocumentJson must be a JSON object");
                        }
                        const Ordered& sceneDoc =
                            (parsed.contains("scene") && parsed["scene"].is_object()) ? parsed["scene"] : parsed;
                        updateModel3dMetadataSceneOnly(db, loaded.row, request.userId, loaded.id, sceneDoc);
                    }
                }
            }
        } else {
            std::string serializedNext;
            if (nextDocJson) {
                const Ordered parsed = parseOrderedStrictOrCorrupt(*nextDocJson, "commitPatch nextDocumentJson");
                if (!parsed.is_object()) {
                    throw store::refuse(ErrorCode::Validation, "nextDocumentJson must be a JSON object");
                }
                serializedNext = savejson::stringifyExact(parsed, 0);
            } else if (payloadFormat == "patch") {
                const Ordered currentDoc = documentPayloadOf(db, request.userId, loaded);
                const Ordered patched = applyJsonPatchPayload(currentDoc, forwardPayload);
                serializedNext = savejson::stringifyExact(patched, 0);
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
                // CPP-70: persist the exact stored blob digests instead of assuming caller's pre-reformat hash.
                const std::string storedBeforeHash = storeUndoBlob(blobBase, savejson::stringifyExact(currentDoc, 0));
                const std::string storedAfterHash = storeUndoBlob(blobBase, serializedNext);
                effectiveInversePayload = formatSnapshotPayload(inversePayload, storedBeforeHash);
                effectiveForwardPayload = formatSnapshotPayload(forwardPayload, storedAfterHash);
            }
            persistColumnDocumentRow(db, database, loaded, request.userId, serializedNext, nextRev, nextUpdatedAt, actorInstance);
        }

        const std::size_t deltaBytes = rawDeltaJson ? rawDeltaJson->size() : 0U;
        const bool deltaOmitted = rawDeltaJson.has_value() && deltaBytes > kMaxInlineDeltaBytes;
        const UndoPruneResult prunedUndo = pushUndoEntry(
            db, database, loaded.projectId, kind, loaded.id, request.userId, request.userId, actorInstance, mutationId,
            loaded.revision, nextRev, label, groupId, payloadFormat, effectiveForwardPayload, effectiveInversePayload,
            nextUpdatedAt, nullptr, nullptr, beforeTextForCoalesce, afterTextForCoalesce);
        appendRevisionDelta(db, kind, loaded.id, request.userId, loaded.revision, nextRev, "apply",
                            mutationId, actorInstance, rawDeltaJson, deltaOmitted, deltaBytes, nextUpdatedAt);

        const Json history = queryHistorySummaryImpl(db, kind, loaded.id);
        auto built = buildMutationReply(loaded, nextRev, nextUpdatedAt, mutationId, actorInstance,
                                        request.userId, rawDeltaJson, history, std::nullopt, "apply");
        recordLiveMutation(db, kind, loaded.id, mutationId, nextRev, nextUpdatedAt, loaded.schemaVersion,
                           requestHash, built.replayOutcome, nextUpdatedAt);

        if (preparedFiles) {
            insertLiveFileMutationMarker(db, loaded.id, mutationId, nextUpdatedAt);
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
        if (prunedUndo.mayAffectBlobs()) {
            (void)sweepUnreferencedUndoBlobs(db, database, request.userId, loaded.projectId, false,
                                             prunedUndo.candidateBlobHashes);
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

        const std::int64_t nextRev = checkedNextRevision(loaded.revision);
        const std::string nextUpdatedAt = store::nextIsoAfter(loaded.updatedAt);
        std::optional<std::string> emittedDelta;
        bool forceDeltaOmitted = false;

        if (payloadFormat == "delta" && kind == "workflow") {
            const Ordered currentDoc = documentPayloadOf(db, request.userId, loaded);
            workflow_core core;
            const auto initRes = core.init(savejson::stringifyExact(currentDoc, 0));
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
            const auto initRes = core.init(savejson::stringifyExact(env, 0));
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
            const auto initRes = core.init(savejson::stringifyExact(env, 0));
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
            const auto initRes = core.init(savejson::stringifyExact(currentDoc, 0));
            if (!initRes.ok) {
                throw store::refuse(ErrorCode::Corrupt, "failed initializing timeline core: " + initRes.errorMessage);
            }
            const auto deltaRes = core.applyDelta(applyPayload);
            if (!deltaRes.ok) {
                throw store::refuse(ErrorCode::Validation,
                                    "failed applying timeline " + direction + " delta: " + deltaRes.errorMessage);
            }
            // CPP-126: normalize authoritative timeline state and emit matching delta on undo/redo too.
            Ordered nextDoc = deltaRes.document;
            std::int64_t normFps = 0, normW = 0, normH = 0, normDur = 0;
            normalizeTimelineDocForPersistence(loaded.row, nextDoc, normFps, normW, normH, normDur);
            persistTimelineRow(db, loaded.row, request.userId, loaded.id, nextDoc, nextRev, nextUpdatedAt, actorInstance);
            emittedDelta = savejson::stringifyExact(timeline_core::computeDelta(currentDoc, nextDoc, false), 0);
        } else if (payloadFormat == "delta" && nodetool::document_cores::extras::parseExtraDocumentKind(kind).has_value()) {
            const ExtraDocumentKind extraKind = *nodetool::document_cores::extras::parseExtraDocumentKind(kind);
            bool model3dFileIsJson = false;
            std::optional<std::string> baseFileHash;
            const std::string initJson = loadExtraCoreInitJson(db, request.userId, loaded, model3dFileIsJson, &baseFileHash);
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
                                     extraKind, deltaRes.document, model3dFileIsJson, baseFileHash,
                                     nextRev, nextUpdatedAt, preparedFiles, std::move(stagedRegistry), hooks);
            emittedDelta = applyPayload;
        } else if (payloadFormat == "patch") {
            // CPP-68: patch undo/redo payloads cannot be applied directly by document cores; omit inline delta.
            forceDeltaOmitted = true;
            if (isFileAuthoritativeKind(kind)) {
                const std::string relPath = fileRelPathForAuthoritative(kind, loaded.row);
                std::string bytesToWrite;
                std::optional<std::string> baseFileHash;
                bool model3dMetaOnly = false;
                if (kind == "text-document") {
                    std::string currentText;
                    if (const auto prior = readProjectFileBytes(db, request.userId, loaded, relPath)) {
                        currentText = *prior;
                        baseFileHash = wire::sha256Hex(*prior);
                    }
                    bytesToWrite = applyTextPatchPayload(currentText, applyPayload);
                } else if (kind == "model3d") {
                    // CPP-54: patch scene metadata when file is binary GLB.
                    bool model3dFileIsJson = false;
                    const std::string initJson = loadExtraCoreInitJson(db, request.userId, loaded, model3dFileIsJson, &baseFileHash);
                    const Ordered currentScene = initJson.empty() ? Ordered::object()
                                                                  : parseOrderedStrictOrCorrupt(initJson, "model3d scene");
                    const Ordered patched = applyJsonPatchPayload(currentScene, applyPayload);
                    if (!model3dFileIsJson) {
                        model3dMetaOnly = true;
                        persistModel3dMetadataScene(db, loaded.row, request.userId, loaded.id, patched, nextRev, nextUpdatedAt);
                    } else {
                        bytesToWrite = savejson::stringifyExact(patched, 0);
                    }
                } else {
                    const auto folder = resolveDocumentFolder(db, request.userId, loaded);
                    if (!folder) {
                        throw store::refuse(ErrorCode::Unavailable, "project folder is unavailable for " + loaded.kind + " " + loaded.id);
                    }
                    if (const auto prior = readFileInFolder(folder->folder, relPath)) {
                        baseFileHash = wire::sha256Hex(*prior);
                    }
                    const Ordered currentDoc = documentPayloadOf(db, request.userId, loaded);
                    const Ordered patched = applyJsonPatchPayload(currentDoc, applyPayload);
                    bytesToWrite = savejson::stringifyExact(patched, 0);
                }
                if (!model3dMetaOnly) {
                    const bool preservePriorBlob = (kind == "model3d" || kind == "game");
                    const auto pub = publishAuthoritativeFile(db, database, roots, request.userId, loaded, mutationId, bytesToWrite,
                                                              preservePriorBlob, false, baseFileHash, true,
                                                              preparedFiles, std::move(stagedRegistry), hooks);
                    updateAuthoritativeRow(db, loaded, request.userId, bytesToWrite, nextRev, nextUpdatedAt, pub.newGameDraftVersionId);
                    if (kind == "model3d" && looksLikeJsonObjectBytes(bytesToWrite)) {
                        clearModel3dMetadataSceneIfPresent(db, loaded.row, request.userId, loaded.id);
                    }
                }
            } else {
                const Ordered currentDoc = documentPayloadOf(db, request.userId, loaded);
                const Ordered nextDoc = applyJsonPatchPayload(currentDoc, applyPayload);
                const std::string serialized = savejson::stringifyExact(nextDoc, 0);
                persistColumnDocumentRow(db, database, loaded, request.userId, serialized, nextRev, nextUpdatedAt, actorInstance);
            }
        } else if (payloadFormat == "snapshot_ref") {
            // CPP-68: snapshot_ref undo/redo payloads cannot be applied directly by document cores; omit inline delta.
            forceDeltaOmitted = true;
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
                std::optional<std::string> baseFileHash;
                const std::string relPath = fileRelPathForAuthoritative(kind, loaded.row);
                if (folder) {
                    if (const auto prior = readFileInFolder(folder->folder, relPath)) {
                        baseFileHash = wire::sha256Hex(*prior);
                    }
                }
                const auto pub = publishAuthoritativeFile(db, database, roots, request.userId, loaded, mutationId, *blobBytes,
                                                          /*preservePriorBlob=*/true, /*storeNewBlob=*/false,
                                                          baseFileHash, true,
                                                          preparedFiles, std::move(stagedRegistry), hooks);
                updateAuthoritativeRow(db, loaded, request.userId, *blobBytes, nextRev, nextUpdatedAt, pub.newGameDraftVersionId);
                if (kind == "model3d") {
                    clearModel3dMetadataSceneIfPresent(db, loaded.row, request.userId, loaded.id);
                }
            } else {
                const Ordered restored = parseOrderedStrictOrCorrupt(*blobBytes, "undo snapshot blob");
                if (!restored.is_object()) {
                    throw store::refuse(ErrorCode::Corrupt, "undo snapshot blob is not valid JSON");
                }
                persistColumnDocumentRow(db, database, loaded, request.userId, savejson::stringifyExact(restored, 0), nextRev, nextUpdatedAt, actorInstance);
            }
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
        const bool deltaOmitted = forceDeltaOmitted || (emittedDelta.has_value() && deltaBytes > kMaxInlineDeltaBytes);
        appendRevisionDelta(db, kind, loaded.id, request.userId, loaded.revision, nextRev, direction,
                            mutationId, actorInstance, emittedDelta, deltaOmitted, deltaBytes, nextUpdatedAt);

        const Json history = queryHistorySummaryImpl(db, kind, loaded.id);
        auto built = buildMutationReply(loaded, nextRev, nextUpdatedAt, mutationId, actorInstance,
                                        request.userId, emittedDelta, history, std::nullopt, direction,
                                        std::nullopt, forceDeltaOmitted);
        recordLiveMutation(db, kind, loaded.id, mutationId, nextRev, nextUpdatedAt, loaded.schemaVersion,
                           requestHash, built.replayOutcome, nextUpdatedAt);

        if (preparedFiles) {
            insertLiveFileMutationMarker(db, loaded.id, mutationId, nextUpdatedAt);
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
                const std::string docName = savesql::textOf(loaded.row, "name");
                const std::string newFilePath = resolveRenamedJsonFilePath(folder->folder, kind, filePath, docName);
                const fs::path newTarget = folder->folder / wire::pathFromUtf8(newFilePath);
                if (!store::insideFolder(folder->folder, newTarget)) {
                    throw store::refuse(ErrorCode::Validation, "renamed file_path escapes project folder");
                }
                const std::string fileText = serializeProjectJsonFile(kind, loaded.row);
                const std::string hash = wire::sha256Hex(fileText);
                const std::string currentHash = savesql::textOf(loaded.row, "file_hash");
                std::optional<std::string> baselineHash;
                if (!currentHash.empty()) {
                    baselineHash = currentHash;
                } else if (const auto savedBaseline = loadPublishedFileBaseline(db, kind, loaded.id)) {
                    baselineHash = savedBaseline->fileHash;
                }
                std::optional<std::string> diskHash;
                if (const auto diskBytes = readFileInFolder(folder->folder, filePath)) {
                    diskHash = wire::sha256Hex(*diskBytes);
                }
                // Verify actual disk content against the last published baseline (clean or dirty).
                if (diskHash) {
                    if (!baselineHash) {
                        throw store::refuse(ErrorCode::FileChanged,
                                            "project file exists without a published baseline at " + filePath,
                                            {{"path", filePath}, {"actualHash", *diskHash}});
                    }
                    if (*diskHash != *baselineHash) {
                        throw store::refuse(ErrorCode::FileChanged,
                                            "project file changed externally at " + filePath,
                                            {{"path", filePath}, {"actualHash", *diskHash}});
                    }
                }
                const bool renamed = (newFilePath != filePath);
                if (renamed || currentHash.empty() || currentHash != hash || !diskHash || *diskHash != hash) {
                    TempStagedFile staged = stageBytesInFolder(folder->folder, fileText);
                    std::vector<filebatch::FileOp> fops;
                    filebatch::FileOp fop;
                    fop.kind = filebatch::FileOp::Kind::Publish;
                    fop.path = newTarget;
                    fop.staged = wire::pathUtf8(staged.path);
                    fop.checkExpectHash = true;
                    fop.expectHash = renamed ? std::nullopt : (diskHash ? baselineHash : std::nullopt);
                    fops.push_back(std::move(fop));
                    if (renamed && diskHash) {
                        filebatch::FileOp rmOp;
                        rmOp.kind = filebatch::FileOp::Kind::Remove;
                        rmOp.path = target;
                        rmOp.checkExpectHash = true;
                        rmOp.expectHash = baselineHash;
                        fops.push_back(std::move(rmOp));
                    }
                    const std::string mutId = transport::randomHex32();
                    auto prepared = filebatch::PreparedBatch::prepare(
                        db, database, std::string(filebatch::kLiveFileMutationKind), loaded.id, mutId, fops, roots,
                        request.userId, std::move(stagedRegistry), hooks);
                    if (auto* err = std::get_if<wire::WireError>(&prepared)) throw Refusal(std::move(*err));
                    preparedFiles.emplace(std::get<filebatch::PreparedBatch>(std::move(prepared)));
                    if (auto applyErr = preparedFiles->apply()) {
                        preparedFiles.reset();
                        throw Refusal(std::move(*applyErr));
                    }
                    insertLiveFileMutationMarker(db, loaded.id, mutId, nowIso);
                }
                Statement updHash(db, "UPDATE " + loaded.table + " SET file_path = ?, file_hash = ?, file_error = NULL WHERE id = ? AND user_id = ?");
                if (!updHash.text(newFilePath).text(hash).text(loaded.id).text(request.userId).done()) {
                    throw store::refuse(ErrorCode::Internal, std::string("failed updating file_hash: ") + sqlite3_errmsg(db));
                }
                clearPublishedFileBaseline(db, kind, loaded.id);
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
                const std::string currentHash = savesql::textOf(loaded.row, "file_hash");
                std::optional<std::string> baselineHash;
                if (!currentHash.empty()) {
                    baselineHash = currentHash;
                } else if (const auto savedBaseline = loadPublishedFileBaseline(db, "image_document", loaded.id)) {
                    baselineHash = savedBaseline->fileHash;
                }
                std::optional<std::string> diskHash;
                if (const auto diskBytes = readFileInFolder(folder->folder, filePath)) {
                    diskHash = wire::sha256Hex(*diskBytes);
                }
                if (diskHash) {
                    if (!baselineHash) {
                        throw store::refuse(ErrorCode::FileChanged,
                                            "sketch file exists without a published baseline at " + filePath,
                                            {{"path", filePath}, {"actualHash", *diskHash}});
                    }
                    if (*diskHash != *baselineHash) {
                        throw store::refuse(ErrorCode::FileChanged,
                                            "sketch file changed externally at " + filePath,
                                            {{"path", filePath}, {"actualHash", *diskHash}});
                    }
                }
                TempStagedFile staged = stageBytesInFolder(folder->folder, request.binaryPayload);
                filebatch::FileOp fop;
                fop.kind = filebatch::FileOp::Kind::Publish;
                fop.path = target;
                fop.staged = wire::pathUtf8(staged.path);
                fop.checkExpectHash = true;
                fop.expectHash = diskHash ? baselineHash : std::nullopt;
                const std::string mutId = transport::randomHex32();
                auto prepared = filebatch::PreparedBatch::prepare(
                    db, database, std::string(filebatch::kLiveFileMutationKind), loaded.id, mutId, {fop}, roots,
                    request.userId, std::move(stagedRegistry), hooks);
                if (auto* err = std::get_if<wire::WireError>(&prepared)) throw Refusal(std::move(*err));
                preparedFiles.emplace(std::get<filebatch::PreparedBatch>(std::move(prepared)));
                if (auto applyErr = preparedFiles->apply()) {
                    preparedFiles.reset();
                    throw Refusal(std::move(*applyErr));
                }
                insertLiveFileMutationMarker(db, loaded.id, mutId, nowIso);
                Statement updHash(db, "UPDATE image_documents SET file_hash = ?, file_error = NULL WHERE id = ? AND user_id = ?");
                if (!updHash.text(computedHash).text(loaded.id).text(request.userId).done()) {
                    throw store::refuse(ErrorCode::Internal, std::string("failed updating image_document file_hash: ") + sqlite3_errmsg(db));
                }
                clearPublishedFileBaseline(db, "image_document", loaded.id);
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
                if (relPath.empty()) {
                    throw store::refuse(ErrorCode::Validation, "text-document " + loaded.id + " is missing its required file path");
                }
                const auto folder = resolveDocumentFolder(db, request.userId, loaded);
                if (!folder) {
                    throw store::refuse(ErrorCode::Unavailable, "project folder is unavailable for text-document " + loaded.id);
                }
                // CPP-55: never substitute empty string when authoritative file is unavailable.
                const auto contentOpt = readFileInFolder(folder->folder, relPath);
                if (!contentOpt) {
                    throw store::refuse(ErrorCode::Unavailable, "text-document file is unavailable at " + relPath);
                }
                const std::string& content = *contentOpt;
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
                // CPP-142: prune text-document autosaves while preserving manual and checkpoint versions.
                if (saveType == "autosave") {
                    Statement prune(db, "DELETE FROM text_document_versions WHERE asset_id = ? AND save_type = 'autosave' "
                                        "AND id NOT IN (SELECT id FROM text_document_versions "
                                        "WHERE asset_id = ? AND save_type = 'autosave' ORDER BY version DESC LIMIT ?)");
                    if (!prune.text(loaded.id).text(loaded.id).integer(kTextAutosaveMaxKeep).done()) {
                        throw store::refuse(ErrorCode::Internal,
                                            std::string("failed pruning text_document_versions autosaves: ") + sqlite3_errmsg(db));
                    }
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
        if (filePath.empty()) return std::nullopt;
        const std::string projectId = store::answeredProject(userId, savesql::textOf(row, "project_id"));
        const auto folder = store::folderOf(db, userId, projectId);
        // CPP-137: treat unavailable project folder as a transient failure so the daemon retries with backoff.
        if (!folder) {
            return "project folder unavailable flushing " + std::string(canonicalKind) + " " + id;
        }

        const fs::path target = folder->folder / wire::pathFromUtf8(filePath);
        if (!store::insideFolder(folder->folder, target)) {
            return "file_path escapes project folder for " + std::string(canonicalKind) + " " + id;
        }

        // CPP-141: rename project-folder JSON file when the document name changed.
        const std::string docName = savesql::textOf(row, "name");
        const std::string newFilePath = resolveRenamedJsonFilePath(folder->folder, canonicalKind, filePath, docName);
        const fs::path newTarget = folder->folder / wire::pathFromUtf8(newFilePath);
        if (!store::insideFolder(folder->folder, newTarget)) {
            return "renamed file_path escapes project folder for " + std::string(canonicalKind) + " " + id;
        }

        const auto savedBaseline = loadPublishedFileBaseline(db, canonicalKind, id);
        std::optional<std::string> baselineHash;
        if (savedBaseline && !savedBaseline->fileHash.empty()) {
            baselineHash = savedBaseline->fileHash;
        }
        std::optional<std::string> diskHash;
        if (const auto diskBytes = readFileInFolder(folder->folder, filePath)) {
            diskHash = wire::sha256Hex(*diskBytes);
        }
        if (diskHash) {
            if (!baselineHash) {
                return "project file exists without a published baseline at " + filePath;
            }
            if (*diskHash != *baselineHash) {
                return "project file changed externally at " + filePath;
            }
        }

        const std::string fileText = serializeProjectJsonFile(canonicalKind, row);
        const std::string hash = wire::sha256Hex(fileText);
        const bool renamed = (newFilePath != filePath);
        TempStagedFile staged = stageBytesInFolder(folder->folder, fileText);

        std::vector<filebatch::FileOp> fops;
        filebatch::FileOp fop;
        fop.kind = filebatch::FileOp::Kind::Publish;
        fop.path = newTarget;
        fop.staged = wire::pathUtf8(staged.path);
        // Guard against external edits using the last published baseline hash (not the newly read disk hash).
        fop.checkExpectHash = true;
        fop.expectHash = renamed ? std::nullopt : (diskHash ? baselineHash : std::nullopt);
        fops.push_back(std::move(fop));
        if (renamed && diskHash) {
            filebatch::FileOp rmOp;
            rmOp.kind = filebatch::FileOp::Kind::Remove;
            rmOp.path = target;
            rmOp.checkExpectHash = true;
            rmOp.expectHash = baselineHash;
            fops.push_back(std::move(rmOp));
        }

        const std::string mutId = transport::randomHex32();
        auto prepared = filebatch::PreparedBatch::prepare(
            db, database, std::string(filebatch::kLiveFileMutationKind), id, mutId, fops, roots,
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
        insertLiveFileMutationMarker(db, id, mutId, nowIso);

        const std::int64_t flushedRev = savesql::integerOf(row, "revision");
        Statement upd(db, "UPDATE " + table + " SET file_path = ?, file_hash = ?, file_error = NULL "
                          "WHERE id = ? AND user_id = ? AND revision = ? AND file_hash IS NULL");
        if (!upd.text(newFilePath).text(hash).text(id).text(userId).integer(flushedRev).done()) {
            rollbackFilesSafely();
            return std::string("failed updating file_hash: ") + sqlite3_errmsg(db);
        }
        clearPublishedFileBaseline(db, canonicalKind, id);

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

void collectUndoRowBlobHashes(std::string_view docKind, std::string_view payloadFormat,
                              std::string_view forwardPayload, std::string_view inversePayload,
                              const fs::path* blobBaseDir,
                              std::unordered_set<std::string>& out) {
    collectNtLayerHashes(forwardPayload, out);
    collectNtLayerHashes(inversePayload, out);
    if (payloadFormat == "snapshot_ref") {
        for (const std::string_view payload : {forwardPayload, inversePayload}) {
            if (auto h = extractSnapshotBlobHash(payload)) {
                out.insert(*h);
                if (blobBaseDir != nullptr && (docKind == "image_document" || docKind == "sketch")) {
                    if (const auto blobBytes = loadUndoBlob(*blobBaseDir, *h)) {
                        collectNtLayerHashes(*blobBytes, out);
                    }
                }
            }
        }
    }
}

std::size_t sweepUnreferencedUndoBlobsForProjects(sqlite3* db, const fs::path& database,
                                                  const std::string& userId,
                                                  const std::set<std::string>& projectIds,
                                                  const std::set<std::string>& alreadyLockedProjects,
                                                  const std::unordered_set<std::string>& justRemovedHashes,
                                                  std::chrono::seconds minAge) {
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
        if (!dirHasSweepableUndoBlobs(dir, justRemovedHashes, minAge)) continue;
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
        if (!dirHasSweepableUndoBlobs(target.dir, justRemovedHashes, minAge)) continue;

        // CPP-63: abort the entire sweep on any SQLite scan error rather than deleting still-referenced blobs.
        std::unordered_set<std::string> liveHashes;
        try {
            liveHashes = collectLiveUndoBlobHashes(db, target.dir.parent_path().parent_path());
        } catch (const std::exception&) {
            continue;
        }

        // Immediately unlink dead blobs known to have been unreferenced by the caller's prune/delete.
        for (const std::string& h : justRemovedHashes) {
            if (!isLowerHex64(h) || liveHashes.contains(h)) continue;
            const fs::path p = target.dir / h;
            std::error_code stEc;
            const auto st = fs::symlink_status(p, stEc);
            if (stEc || !fs::is_regular_file(st)) continue;
            std::error_code rmEc;
            if (fs::remove(p, rmEc) && !rmEc) {
                ++sweptTotal;
            }
        }

        // Sweep unknown unreferenced blobs only after `minAge` has elapsed so freshly staged
        // blobs from Node (before commit) are never deleted by a concurrent GC sweep.
        const auto fileNow = fs::file_time_type::clock::now();
        std::error_code ec;
        for (auto it = fs::directory_iterator(target.dir, ec); !ec && it != fs::directory_iterator(); it.increment(ec)) {
            std::error_code stEc;
            const auto st = fs::symlink_status(it->path(), stEc);
            if (stEc || !fs::is_regular_file(st)) continue;
            const std::string name = wire::pathUtf8(it->path().filename());
            if (!isLowerHex64(name)) continue;
            if (liveHashes.contains(name) || justRemovedHashes.contains(name)) continue;
            if (minAge.count() > 0) {
                std::error_code mtimeEc;
                const auto mtime = fs::last_write_time(it->path(), mtimeEc);
                if (mtimeEc || mtime + minAge > fileNow) continue;
            }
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
                                       bool folderLockAlreadyHeld,
                                       const std::unordered_set<std::string>& justRemovedHashes,
                                       std::chrono::seconds minAge) {
    std::set<std::string> alreadyLocked;
    if (folderLockAlreadyHeld) {
        if (const auto folder = store::folderOf(db, userId, projectId)) {
            alreadyLocked.insert(folder->projectId);
        } else {
            alreadyLocked.insert(projectId);
        }
    }
    return sweepUnreferencedUndoBlobsForProjects(db, database, userId, {projectId}, alreadyLocked,
                                                 justRemovedHashes, minAge);
}

// ---- Shared Cross-Store Helpers (CPP-61, CPP-64, CPP-66, CPP-124, CPP-140) --

bool isLowerHex64(std::string_view s) noexcept {
    return s.size() == 64 && std::all_of(s.begin(), s.end(), [](char c) {
        return (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f');
    });
}

fs::path undoBlobDir(const fs::path& baseDir) { return baseDir / ".nodetool" / "undo-blobs"; }

// CPP-64: durable publication (temp + full sync + atomic rename + dir sync) and existing-blob integrity check.
std::string storeUndoBlob(const fs::path& baseDir, std::string_view bytes) {
    const std::string hash = wire::sha256Hex(bytes);
    const fs::path dir = undoBlobDir(baseDir);
    std::error_code ec;
    const bool dirExisted = fs::is_directory(dir, ec);
    if (!dirExisted) {
        fs::create_directories(dir, ec);
        if (ec) {
            throw store::refuse(ErrorCode::Internal, "cannot create undo-blobs directory: " + ec.message());
        }
        (void)gapfiles::syncDirectory(dir.parent_path());
    }
    const fs::path finalPath = dir / hash;
    if (fs::exists(finalPath, ec)) {
        if (const auto existing = loadUndoBlob(baseDir, hash)) {
            return hash;
        }
        // Existing file is corrupt or truncated; replace durably below.
    }
    if (!gapfiles::writeFileDurable(finalPath, bytes)) {
        throw store::refuse(ErrorCode::Internal, "failed durably storing undo blob " + hash);
    }
    return hash;
}

// CPP-64: complete read with SHA-256 verification before returning blob bytes.
std::optional<std::string> loadUndoBlob(const fs::path& baseDir, std::string_view hash) {
    if (!isLowerHex64(hash)) return std::nullopt;
    const fs::path path = undoBlobDir(baseDir) / std::string(hash);
    std::string out;
    if (!gapfiles::readChunks(path, [&](const char* data, std::size_t n) { out.append(data, n); })) {
        return std::nullopt;
    }
    if (wire::sha256Hex(out) != hash) {
        return std::nullopt;
    }
    return out;
}

std::optional<std::string> extractSnapshotBlobHash(std::string_view payload) {
    if (isLowerHex64(payload)) return std::string(payload);
    const Json parsed = Json::parse(payload, nullptr, false);
    if (parsed.is_object()) {
        for (const char* key : {"sha256", "blobSha256", "blobHash", "hash"}) {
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

Json queryHistorySummary(sqlite3* db, std::string_view canonicalKind, const std::string& docId) {
    return queryHistorySummaryImpl(db, canonicalKind, docId);
}

bool clearRedoBranch(sqlite3* db, std::string_view canonicalKind, const std::string& docId) {
    if (!tableExistsLocal(db, "document_undo_entries")) return false;
    Statement del(db, "DELETE FROM document_undo_entries WHERE kind = ? AND document_id = ? AND state = 'undone'");
    if (!del.text(std::string(canonicalKind)).text(docId).done()) {
        throw store::refuse(ErrorCode::Internal, std::string("failed clearing redo branch: ") + sqlite3_errmsg(db));
    }
    return sqlite3_changes(db) > 0;
}

bool clearUndoHistory(sqlite3* db, std::string_view canonicalKind, const std::string& docId) {
    if (!tableExistsLocal(db, "document_undo_entries")) return false;
    Statement del(db, "DELETE FROM document_undo_entries WHERE kind = ? AND document_id = ?");
    if (!del.text(std::string(canonicalKind)).text(docId).done()) {
        throw store::refuse(ErrorCode::Internal, std::string("failed clearing undo history: ") + sqlite3_errmsg(db));
    }
    return sqlite3_changes(db) > 0;
}

std::optional<fs::path> resolveUndoBlobBaseForDoc(sqlite3* db, const std::string& userId,
                                                  std::string_view canonicalKind, const std::string& docId) {
    const auto norm = normalizeKind(canonicalKind);
    if (!norm) return std::nullopt;
    const std::string table(tableFor(*norm));
    if (table.empty() || !tableExistsLocal(db, table.c_str())) return std::nullopt;
    Statement q(db, "SELECT * FROM " + table + " WHERE id = ? AND user_id = ? LIMIT 1");
    if (!q.text(docId).text(userId).row()) {
        store::requireOk(db, q, "undo blob base lookup");
        return std::nullopt;
    }
    LoadedDoc loaded;
    loaded.kind = std::string(*norm);
    loaded.table = table;
    loaded.row = q.all();
    loaded.id = docId;
    loaded.projectId = store::answeredProject(userId, savesql::textOf(loaded.row, "project_id"));
    if (const auto folder = resolveDocumentFolder(db, userId, loaded)) {
        return folder->folder;
    }
    return std::nullopt;
}

} // namespace nodetool::daemon::server::documentlive
