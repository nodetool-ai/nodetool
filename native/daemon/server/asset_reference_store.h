#pragma once

#include "asset_references.h"

#include <cstdint>
#include <optional>
#include <string>
#include <unordered_set>
#include <vector>

struct sqlite3;

namespace nodetool::daemon::server::assetmanage {

// Aggregated document_undo_entries asset reference hit for one (kind, documentId).
// Immutable value computed on the calling worker thread.
struct UndoReferenceHit {
    std::string kind;
    std::string documentId;
    std::optional<std::string> documentName;
    std::vector<std::string> assetIds;
    std::optional<std::int64_t> maxAppliedSeq;
    std::optional<std::int64_t> minUndoneSeq;
};

// Checks live documents, draft/published version snapshots, entities, and
// document_undo_entries (skipping self-owned model3d/text-document rows in `ids`).
// - Throws hard InUse on any live document, version snapshot, or entity reference
//   (never bypassed by `clearUndoReferences`).
// - When referenced ONLY in other documents' document_undo_entries:
//   * clearUndoReferences == false: throws structured InUse carrying
//     `reason = "undo_history_only"` and `documents = [{kind, id, name, assetIds}]`.
//   * clearUndoReferences == true: returns the UndoReferenceHit list to prune inside
//     the caller's SQLite delete transaction via `pruneDocumentUndoReferences`.
std::vector<UndoReferenceHit> requireAssetsUnreferenced(
    sqlite3* db,
    const std::string& userId,
    const AssetReferenceCheck::Ids& ids,
    bool clearUndoReferences = false);

// Runs contiguous prefix/suffix range pruning inside an open SQLite delete transaction
// per affected `(kind, documentId)`:
// - DELETE applied prefix: `state = 'applied' AND seq <= maxAppliedSeq`
// - DELETE undone suffix: `state = 'undone' AND seq >= minUndoneSeq`
// Preserves strictly newer `'applied'` and strictly earlier `'undone'` entries.
void pruneDocumentUndoReferences(
    sqlite3* db,
    const std::string& userId,
    const std::vector<UndoReferenceHit>& undoHits,
    std::unordered_set<std::string>* removedBlobHashesOut = nullptr);

} // namespace nodetool::daemon::server::assetmanage
