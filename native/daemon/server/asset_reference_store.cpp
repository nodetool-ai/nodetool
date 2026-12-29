#include "asset_reference_store.h"

#include "document_live_store.h"
#include "gap_files.h"
#include "gap_names.h"
#include "store_common.h"

#include "nodetool/daemon/wire/paths.h"

#include <algorithm>
#include <filesystem>
#include <map>
#include <optional>
#include <set>
#include <utility>
#include <vector>

namespace nodetool::daemon::server::assetmanage {
namespace {

namespace fs = std::filesystem;
using Json = nlohmann::json;
using savesql::Statement;
using store::refuse;
using wire::ErrorCode;

bool tableExists(sqlite3* db, const char* table) {
    Statement query(db, "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?");
    const bool found = query.text(table).row();
    store::requireOk(db, query, "the table schema");
    return found;
}

std::set<std::string> tableColumns(sqlite3* db, const char* table) {
    std::set<std::string> cols;
    Statement pragma(db, std::string("PRAGMA table_info(") + table + ")");
    while (pragma.row()) {
        cols.insert(savesql::textOf(pragma.all(), "name"));
    }
    store::requireOk(db, pragma, std::string(table) + " table schema");
    return cols;
}

const char* documentTableForUndoKind(std::string_view kind) noexcept {
    if (kind == "workflow") return "nodetool_workflows";
    if (kind == "timeline") return "timeline_sequences";
    if (kind == "script") return "scripts";
    if (kind == "storyboard") return "storyboards";
    if (kind == "image_document" || kind == "sketch") return "image_documents";
    if (kind == "application") return "applications";
    if (kind == "jsscript") return "js_scripts";
    if (kind == "game") return "games";
    if (kind == "model3d" || kind == "text-document") return "nodetool_assets";
    return nullptr;
}

std::optional<std::string> resolveUndoDocumentName(sqlite3* db, std::string_view kind, const std::string& docId) {
    const char* table = documentTableForUndoKind(kind);
    if (table == nullptr || !tableExists(db, table)) return std::nullopt;
    const auto cols = tableColumns(db, table);
    if (!cols.contains("name")) return std::nullopt;
    Statement q(db, std::string("SELECT name FROM ") + table + " WHERE id = ? LIMIT 1");
    if (!q.text(docId).row()) {
        store::requireOk(db, q, "undo document name lookup");
        return std::nullopt;
    }
    const std::string name = savesql::textOf(q.all(), "name");
    return name.empty() ? std::nullopt : std::optional<std::string>(name);
}

bool isSelfOwnedAssetDocumentKind(std::string_view kind) noexcept {
    return kind == "model3d" || kind == "text-document";
}

} // namespace

std::vector<UndoReferenceHit> requireAssetsUnreferenced(
    sqlite3* db,
    const std::string& userId,
    const AssetReferenceCheck::Ids& ids,
    bool clearUndoReferences) {
    if (ids.empty()) return {};
    AssetReferenceCheck references(ids);

    Statement entities(db, "SELECT id, metadata FROM nodetool_assets WHERE user_id = ? AND metadata IS NOT NULL");
    entities.text(userId);
    while (entities.row()) {
        const auto row = entities.all();
        references.addEntity(savesql::textOf(row, "id"), savesql::textOf(row, "metadata"));
    }
    store::requireOk(db, entities, "asset references from entity metadata");

    const auto scan = [&](const char* table, const char* columns, bool hasAssetSource = false, bool storyboard = false) {
        // Older database fixtures may omit a document kind.
        if (!tableExists(db, table)) return;
        Statement rows(db, std::string("SELECT ") + columns + " FROM " + table + " WHERE user_id = ?");
        rows.text(userId);
        while (rows.row()) {
            const auto row = rows.all();
            if (hasAssetSource && ids.contains(savesql::textOf(row, "asset_id"))) continue;
            for (const auto& [column, value] : row) {
                if (hasAssetSource && column == "asset_id") continue;
                if (const auto* payload = std::get_if<std::string>(&value);
                    payload && (column == "thumbnail_asset_id" ? ids.contains(*payload) : references.documentReferences(*payload, storyboard))) {
                    throw refuse(ErrorCode::InUse, "An asset is referenced by a saved document");
                }
            }
        }
        store::requireOk(db, rows, "asset references from saved documents");
    };
    scan("storyboards", "document", false, true);
    scan("scripts", "document");
    scan("timeline_sequences", "document");
    scan("image_documents", "document, thumbnail_asset_id");
    scan("js_scripts", "document");
    scan("applications", "document");
    scan("nodetool_workflows", "graph, settings, thumbnail, thumbnail_url, html_app, app_doc");
    scan("nodetool_workflow_versions", "graph");
    scan("timeline_sequence_versions", "document");
    scan("image_document_versions", "document");
    scan("js_script_versions", "document");
    scan("application_versions", "document, workflow_graphs");
    scan("text_document_versions", "asset_id, content", true);

    // Games store their saved JSON documents in workspace files under `source_root`
    // (web revisions/drafts and native C++ game snapshots), or in a `document` column
    // when present in minimal test schemas.
    if (tableExists(db, "games")) {
        const std::set<std::string> gameCols = tableColumns(db, "games");
        if (gameCols.contains("document")) {
            scan("games", "document");
        }
        if (gameCols.contains("source_root")) {
            std::string selectCols = "id, project_id, source_root";
            if (gameCols.contains("workspace_id")) selectCols += ", workspace_id";
            if (gameCols.contains("current_revision")) selectCols += ", current_revision";
            if (gameCols.contains("draft_version_id")) selectCols += ", draft_version_id";
            const bool hasDraftChangesTable = tableExists(db, "game_draft_changes");
            Statement gamesStmt(db, "SELECT " + selectCols + " FROM games WHERE user_id = ?");
            gamesStmt.text(userId);
            std::map<std::string, std::optional<fs::path>> wsRoots;
            std::map<std::string, std::optional<fs::path>> projRoots;
            while (gamesStmt.row()) {
                const auto row = gamesStmt.all();
                const std::string gameId = savesql::textOf(row, "id");
                const std::string sourceRoot = savesql::textOf(row, "source_root");
                if (sourceRoot.empty()) continue;
                std::optional<fs::path> root;
                if (gameCols.contains("workspace_id")) {
                    const std::string wsId = savesql::textOf(row, "workspace_id");
                    if (!wsId.empty()) {
                        auto [it, inserted] = wsRoots.try_emplace(wsId);
                        if (inserted) {
                            Statement ws(db, "SELECT path FROM nodetool_workspaces WHERE id = ? AND user_id = ?");
                            if (ws.text(wsId).text(userId).row()) {
                                std::error_code ec;
                                const fs::path p = fs::canonical(wire::pathFromUtf8(savesql::textOf(ws.all(), "path")), ec);
                                if (!ec && fs::is_directory(p, ec)) it->second = p;
                            }
                            store::requireOk(db, ws, "game workspace lookup");
                        }
                        root = it->second;
                    }
                }
                if (!root) {
                    const std::string proj = savesql::textOf(row, "project_id");
                    auto [it, inserted] = projRoots.try_emplace(proj);
                    if (inserted) {
                        if (const auto folder = store::folderOf(db, userId, proj)) it->second = folder->folder;
                    }
                    root = it->second;
                }
                if (!root) continue;

                std::set<std::string> candidates;
                const std::string rev = gameCols.contains("current_revision") ? savesql::textOf(row, "current_revision") : std::string();
                const std::string draftVer = gameCols.contains("draft_version_id") ? savesql::textOf(row, "draft_version_id") : std::string();
                if (!rev.empty()) candidates.insert(sourceRoot + "/revisions/" + rev + "/game.json");
                candidates.insert(sourceRoot + "/draft.json");
                if (!draftVer.empty()) {
                    candidates.insert(sourceRoot + "/drafts/" + draftVer + ".json");
                    if (const auto dot = draftVer.find('.'); dot != std::string::npos && dot > 0) {
                        candidates.insert(sourceRoot + "/drafts/" + draftVer.substr(0, dot) + ".json");
                    }
                }
                candidates.insert(sourceRoot + "/native/" + (draftVer.empty() ? std::string("initial") : draftVer) + ".json");
                // CPP-22: scan retained undo draft versions referenced by game_draft_changes.before_digest.
                if (hasDraftChangesTable && !gameId.empty()) {
                    Statement changesStmt(db, "SELECT DISTINCT before_digest FROM game_draft_changes "
                                              "WHERE game_id = ? AND before_digest IS NOT NULL AND before_digest != ''");
                    changesStmt.text(gameId);
                    while (changesStmt.row()) {
                        const std::string beforeDigest = savesql::textOf(changesStmt.all(), "before_digest");
                        if (beforeDigest.empty()) continue;
                        candidates.insert(sourceRoot + "/drafts/" + beforeDigest + ".json");
                        if (const auto dot = beforeDigest.find('.'); dot != std::string::npos && dot > 0) {
                            candidates.insert(sourceRoot + "/drafts/" + beforeDigest.substr(0, dot) + ".json");
                        }
                    }
                    store::requireOk(db, changesStmt, "game draft change lookup");
                }

                constexpr std::size_t maxGameBytes = std::size_t{16} * 1024U * 1024U;
                for (const std::string& rel : candidates) {
                    const auto full = gapnames::pathUnder(*root, rel);
                    if (!full) continue;
                    const auto facts = gapfiles::factsOfChecked(*full);
                    if (facts.status == gapfiles::FileFactsStatus::NotFound ||
                        (facts.status == gapfiles::FileFactsStatus::Ok && !facts.facts.regular)) {
                        continue;
                    }
                    const auto parent = gapfiles::PinnedDir::openNoFollow(full->parent_path());
                    const auto text = parent ? parent->readRegularFile(wire::pathUtf8(full->filename()), maxGameBytes) : std::nullopt;
                    if (!text) throw refuse(ErrorCode::Unavailable, "A saved game document could not be checked for asset references");
                    if (references.documentReferences(*text)) {
                        throw refuse(ErrorCode::InUse, "An asset is referenced by a saved document");
                    }
                }
            }
            store::requireOk(db, gamesStmt, "asset references from games");
        }
    }

    // A Markdown save can leave the newest content only in its project file.
    Statement markdown(db, "SELECT id, project_id, workspace_path FROM nodetool_assets WHERE user_id = ? AND "
                             "workspace_path IS NOT NULL AND workspace_path != '' AND "
                             "(content_type IN ('text/markdown', 'text/x-markdown') OR lower(name) LIKE '%.md' OR lower(name) LIKE '%.markdown')");
    markdown.text(userId);
    std::map<std::string, std::optional<fs::path>> roots;
    while (markdown.row()) {
        const auto row = markdown.all();
        if (ids.contains(savesql::textOf(row, "id"))) continue;
        const auto project = savesql::textOf(row, "project_id");
        auto [root, inserted] = roots.try_emplace(project);
        if (inserted) {
            if (const auto folder = store::folderOf(db, userId, project)) root->second = folder->folder;
        }
        if (!root->second) continue;
        const auto path = gapnames::pathUnder(*root->second, savesql::textOf(row, "workspace_path"));
        if (!path) continue;
        const auto facts = gapfiles::factsOfChecked(*path);
        if (facts.status == gapfiles::FileFactsStatus::NotFound ||
            (facts.status == gapfiles::FileFactsStatus::Ok && !facts.facts.regular)) continue;
        const auto parent = gapfiles::PinnedDir::openNoFollow(path->parent_path());
        constexpr std::size_t maxMarkdownBytes = 16U * 1024U * 1024U;
        const auto text = parent ? parent->readRegularFile(wire::pathUtf8(path->filename()), maxMarkdownBytes) : std::nullopt;
        if (!text) throw refuse(ErrorCode::Unavailable, "A saved Markdown document could not be checked for asset references");
        if (references.documentReferences(*text)) throw refuse(ErrorCode::InUse, "An asset is referenced by a saved document");
    }
    store::requireOk(db, markdown, "asset references from Markdown files");
    if (references.entityReferences()) throw refuse(ErrorCode::InUse, "An asset is referenced by an entity");

    // Scan `document_undo_entries` (`forward_payload` / `inverse_payload`), skipping self-owned
    // rows where `kind IN ('model3d', 'text-document') AND document_id IN (ids)` (D3 §3, Testing Decisions §6).
    std::vector<UndoReferenceHit> undoHits;
    if (tableExists(db, "document_undo_entries")) {
        const auto undoCols = tableColumns(db, "document_undo_entries");
        if (undoCols.contains("user_id") && undoCols.contains("seq") && undoCols.contains("state") &&
            undoCols.contains("forward_payload") && undoCols.contains("inverse_payload")) {
            struct UndoAgg {
                std::set<std::string> assetIds;
                std::optional<std::int64_t> maxAppliedSeq;
                std::optional<std::int64_t> minUndoneSeq;
            };
            std::map<std::pair<std::string, std::string>, UndoAgg> byDoc;

            const bool hasPayloadFormat = undoCols.contains("payload_format");
            std::map<std::pair<std::string, std::string>, std::optional<fs::path>> blobBaseCache;
            const char* dbFilename = sqlite3_db_filename(db, "main");
            const fs::path dbParentDir = (dbFilename != nullptr && dbFilename[0] != '\0')
                                             ? wire::pathFromUtf8(dbFilename).parent_path()
                                             : fs::path();
            const auto blobBaseFor = [&](const std::string& docKind, const std::string& docId) -> std::optional<fs::path> {
                auto [it, inserted] = blobBaseCache.try_emplace({docKind, docId});
                if (inserted) {
                    auto resolved = documentlive::resolveUndoBlobBaseForDoc(db, userId, docKind, docId);
                    if (resolved) {
                        it->second = std::move(*resolved);
                    } else if (!dbParentDir.empty()) {
                        it->second = dbParentDir;
                    }
                }
                return it->second;
            };

            const std::string undoSql =
                hasPayloadFormat
                    ? "SELECT kind, document_id, seq, state, payload_format, forward_payload, inverse_payload "
                      "FROM document_undo_entries WHERE user_id = ?"
                    : "SELECT kind, document_id, seq, state, forward_payload, inverse_payload "
                      "FROM document_undo_entries WHERE user_id = ?";
            Statement undoRows(db, undoSql);
            undoRows.text(userId);
            while (undoRows.row()) {
                const auto row = undoRows.all();
                const std::string docKind = savesql::textOf(row, "kind");
                const std::string docId = savesql::textOf(row, "document_id");
                if (docKind.empty() || docId.empty()) continue;
                if (isSelfOwnedAssetDocumentKind(docKind) && ids.contains(docId)) continue;
                const std::string state = savesql::textOf(row, "state");
                if (state != "applied" && state != "undone") continue;
                const std::int64_t seq = savesql::integerOf(row, "seq");
                const std::string payloadFormat = hasPayloadFormat ? savesql::textOf(row, "payload_format") : std::string();
                const bool isStoryboard = docKind == "storyboard";

                std::set<std::string> matched;
                for (const char* col : {"forward_payload", "inverse_payload"}) {
                    const std::string payload = savesql::textOf(row, col);
                    if (payload.empty()) continue;
                    for (std::string& id : references.matchedAssets(payload, isStoryboard)) {
                        matched.insert(std::move(id));
                    }
                    // CPP-66: scan retained undo snapshot blobs referenced by snapshot_ref entries.
                    if (payloadFormat == "snapshot_ref") {
                        const auto hash = documentlive::extractSnapshotBlobHash(payload);
                        if (!hash) continue;
                        const auto baseDir = blobBaseFor(docKind, docId);
                        if (!baseDir) {
                            throw refuse(ErrorCode::Unavailable,
                                         "Cannot resolve undo snapshot storage for " + docKind + " " + docId);
                        }
                        const auto blobBytes = documentlive::loadUndoBlob(*baseDir, *hash);
                        if (!blobBytes) {
                            throw refuse(ErrorCode::Unavailable,
                                         "Cannot verify asset references in missing or corrupt undo snapshot blob " + *hash);
                        }
                        for (std::string& id : references.matchedAssets(*blobBytes, isStoryboard)) {
                            matched.insert(std::move(id));
                        }
                    }
                }
                if (matched.empty()) continue;

                UndoAgg& agg = byDoc[{docKind, docId}];
                agg.assetIds.insert(matched.begin(), matched.end());
                if (state == "applied") {
                    agg.maxAppliedSeq = agg.maxAppliedSeq ? std::max(*agg.maxAppliedSeq, seq) : seq;
                } else {
                    agg.minUndoneSeq = agg.minUndoneSeq ? std::min(*agg.minUndoneSeq, seq) : seq;
                }
            }
            store::requireOk(db, undoRows, "asset references from document undo entries");

            undoHits.reserve(byDoc.size());
            for (auto& [key, agg] : byDoc) {
                UndoReferenceHit hit;
                hit.kind = key.first;
                hit.documentId = key.second;
                hit.documentName = resolveUndoDocumentName(db, key.first, key.second);
                hit.assetIds.assign(agg.assetIds.begin(), agg.assetIds.end());
                hit.maxAppliedSeq = agg.maxAppliedSeq;
                hit.minUndoneSeq = agg.minUndoneSeq;
                undoHits.push_back(std::move(hit));
            }
        }
    }

    if (!undoHits.empty() && !clearUndoReferences) {
        Json documents = Json::array();
        std::string summary;
        for (std::size_t i = 0; i < undoHits.size(); ++i) {
            const auto& hit = undoHits[i];
            documents.push_back({
                {"kind", hit.kind},
                {"id", hit.documentId},
                {"name", hit.documentName ? Json(*hit.documentName) : Json(nullptr)},
                {"assetIds", hit.assetIds},
            });
            if (i < 3U) {
                if (i > 0U) summary += ", ";
                summary += hit.documentName
                               ? (hit.kind + " \"" + *hit.documentName + "\"")
                               : (hit.kind + " " + hit.documentId);
            }
        }
        const std::string extra = undoHits.size() > 3U
                                      ? (" (+" + std::to_string(undoHits.size() - 3U) + " more)")
                                      : std::string();
        throw refuse(ErrorCode::InUse,
                     "Asset is referenced only in document undo history (" + summary + extra +
                         "). Pass clearUndoReferences to prune those undo entries and delete it.",
                     {{"reason", "undo_history_only"}, {"documents", std::move(documents)}});
    }

    return undoHits;
}

void pruneDocumentUndoReferences(
    sqlite3* db,
    const std::string& userId,
    const std::vector<UndoReferenceHit>& undoHits,
    std::unordered_set<std::string>* removedBlobHashesOut) {
    if (undoHits.empty() || !tableExists(db, "document_undo_entries")) return;
    const auto collectRange = [&](const UndoReferenceHit& hit, std::string_view state, std::string_view cmp,
                                  std::int64_t seqBound) {
        if (removedBlobHashesOut == nullptr) return;
        std::optional<std::filesystem::path> blobBase;
        bool resolvedBase = false;
        Statement q(db, std::string("SELECT kind, payload_format, forward_payload, inverse_payload "
                                    "FROM document_undo_entries "
                                    "WHERE user_id = ? AND kind = ? AND document_id = ? AND state = '") +
                            std::string(state) + "' AND seq " + std::string(cmp) + " ?");
        q.text(userId).text(hit.kind).text(hit.documentId).integer(seqBound);
        while (q.row()) {
            const savesql::Row r = q.all();
            const std::string docKind = savesql::textOf(r, "kind");
            const std::string fmt = savesql::textOf(r, "payload_format");
            const std::filesystem::path* basePtr = nullptr;
            if (fmt == "snapshot_ref" && (docKind == "image_document" || docKind == "sketch")) {
                if (!resolvedBase) {
                    blobBase = documentlive::resolveUndoBlobBaseForDoc(db, userId, hit.kind, hit.documentId);
                    resolvedBase = true;
                }
                if (blobBase) basePtr = &*blobBase;
            }
            documentlive::collectUndoRowBlobHashes(docKind, fmt, savesql::textOf(r, "forward_payload"),
                                                   savesql::textOf(r, "inverse_payload"), basePtr,
                                                   *removedBlobHashesOut);
        }
        store::requireOk(db, q, "undo reference blob hash scan");
    };
    for (const auto& hit : undoHits) {
        if (hit.maxAppliedSeq) {
            collectRange(hit, "applied", "<=", *hit.maxAppliedSeq);
            Statement del(db, "DELETE FROM document_undo_entries "
                              "WHERE user_id = ? AND kind = ? AND document_id = ? AND state = 'applied' AND seq <= ?");
            if (!del.text(userId).text(hit.kind).text(hit.documentId).integer(*hit.maxAppliedSeq).done()) {
                throw refuse(ErrorCode::Internal,
                             std::string("failed pruning applied undo history prefix: ") + sqlite3_errmsg(db));
            }
        }
        if (hit.minUndoneSeq) {
            collectRange(hit, "undone", ">=", *hit.minUndoneSeq);
            Statement del(db, "DELETE FROM document_undo_entries "
                              "WHERE user_id = ? AND kind = ? AND document_id = ? AND state = 'undone' AND seq >= ?");
            if (!del.text(userId).text(hit.kind).text(hit.documentId).integer(*hit.minUndoneSeq).done()) {
                throw refuse(ErrorCode::Internal,
                             std::string("failed pruning undone redo history suffix: ") + sqlite3_errmsg(db));
            }
        }
    }
}

} // namespace nodetool::daemon::server::assetmanage
