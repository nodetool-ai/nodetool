#pragma once

#include "descriptor_registry.h"
#include "file_batch.h"
#include "generic_write_store.h"
#include "read_store.h"
#include "store_common.h"

#include "nodetool/core/folder_roots.h"
#include "nodetool/daemon/wire/messages.h"

#include <chrono>
#include <cstdint>
#include <filesystem>
#include <memory>
#include <optional>
#include <set>
#include <string>
#include <string_view>
#include <unordered_set>
#include <vector>

// Unified headless live document operations (`documents.live.v1`, D1, D2 §4-5, D4 §1):
// - Read-lane: documents.getSnapshot, documents.getDeltasSince, documents.uiHint (scope check)
// - Write-lane: documents.applyOp, documents.applyBatch, documents.commitPatch,
//               documents.undo, documents.redo, documents.checkpoint
// - Project-folder sync: 500 ms debounced dirty JSON row flush, Daemon::beginDrain flush,
//                        and startup dirty-row recovery under FolderLock.
// Free functions with no global/static mutable state: safe on the thread that owns `db`.
namespace nodetool::daemon::server::documentlive {

inline constexpr std::size_t kMaxInlineDeltaBytes = 256U * 1024U;
inline constexpr std::size_t kReplayDeltaCapBytes = 64U * 1024U;
inline constexpr std::int64_t kCoalesceWindowMs = 500;
inline constexpr std::size_t kMaxBatchOps = 64;
inline constexpr std::int64_t kDefaultUndoLimit = 100;
inline constexpr std::int64_t kSketchUndoLimit = 30;
inline constexpr std::int64_t kMaxUndoBytes = 16LL * 1024LL * 1024LL;
inline constexpr std::int64_t kRevisionDeltasKept = 64;
inline constexpr std::int64_t kMutationsKeptPerDoc = 128;
inline constexpr std::chrono::seconds kDefaultUndoBlobGcMinAge{60};
// Private `document_mutations` kind persisting the last published file hash while
// a live document row has `file_hash = NULL` pending flush or checkpoint.
inline constexpr std::string_view kPublishedFileBaselineKind = "__doc_file_baseline__";

// Normalizes wire kind aliases ("sketch" -> "image_document"). Nullopt for unknown kinds.
std::optional<std::string_view> normalizeKind(std::string_view kind) noexcept;
bool isLiveDocumentKind(std::string_view kind) noexcept;
bool isColumnBackedJsonKind(std::string_view canonicalKind) noexcept;
bool isFileAuthoritativeKind(std::string_view canonicalKind) noexcept;
bool isDraftVersionedKind(std::string_view canonicalKind) noexcept;

// Whether `method` is served by `documentlive::runRead` / `documentlive::runWrite`.
bool servesRead(std::string_view method) noexcept;
bool servesWrite(std::string_view method) noexcept;

// Read-lane entry point (`documents.getSnapshot`, `documents.getDeltasSince`, `documents.uiHint`).
ReadOutcome runRead(sqlite3* db, const ReadRequest& request, const DescriptorRegistry* registry = nullptr);

struct WriteRequest {
    std::string method;
    std::string userId;
    std::string defaultWriterInstance;
    std::string input;          // JSON params (with daemon-injected `scope` if session-scoped)
    std::string binaryPayload;  // raw bytes from frame payload (`fileBytes` / `materializedFileBytes`)
    std::uint64_t maxReplyBytes = wire::Limits{}.maxPayloadBytes;
};

// Write-lane entry point (`documents.applyOp`, `documents.applyBatch`, `documents.commitPatch`,
// `documents.undo`, `documents.redo`, `documents.checkpoint`).
RowWriteOutcome runWrite(sqlite3* db, const std::filesystem::path& database, const DescriptorRegistry& registry,
                         const FolderRoots& roots, const WriteRequest& request,
                         filebatch::StagedRegistry stagedRegistry = {},
                         std::shared_ptr<filebatch::Hooks> hooks = nullptr);

// Flushes one specific dirty column-backed JSON row (`file_path IS NOT NULL AND file_hash IS NULL`)
// to its project folder under FolderLock via filebatch::PreparedBatch.
// Returns std::nullopt on success or clean no-op, or an error description on non-fatal failure.
std::optional<std::string> flushDirtyJsonRow(sqlite3* db, const std::filesystem::path& database,
                                             const FolderRoots& roots, const std::string& userId,
                                             std::string_view canonicalKind, const std::string& id,
                                             filebatch::StagedRegistry stagedRegistry = {},
                                             std::shared_ptr<filebatch::Hooks> hooks = nullptr);

// Flushes all dirty column-backed JSON rows (`file_path IS NOT NULL AND file_hash IS NULL`)
// across the 6 column-backed JSON document tables under FolderLock via filebatch::PreparedBatch.
// Used by Daemon::beginDrain (before stopping GenericWriteStore) and daemon startup recovery.
std::size_t flushAllDirtyJsonRows(sqlite3* db, const std::filesystem::path& database,
                                  const FolderRoots& roots,
                                  filebatch::StagedRegistry stagedRegistry = {},
                                  std::shared_ptr<filebatch::Hooks> hooks = nullptr,
                                  std::vector<std::string>* warnings = nullptr);

// Startup recovery entry point: opens a short-lived RW SQLite handle, repairs any dirty
// column-backed JSON rows (`file_path IS NOT NULL AND file_hash IS NULL`) under FolderLock,
// and closes the handle before worker threads open.
std::size_t recoverDirtyJsonRowsOnStartup(const std::filesystem::path& database,
                                          const FolderRoots& roots,
                                          filebatch::StagedRegistry stagedRegistry = {},
                                          std::shared_ptr<filebatch::Hooks> hooks = nullptr,
                                          std::vector<std::string>* warnings = nullptr);

// Appends a legacy `rows.write` revision delta (`delta_omitted = 1`, `transition_type = 'legacy_save'`)
// and prunes `document_revision_deltas` to the newest 64 rows.
void appendLegacyRevisionDelta(sqlite3* db, std::string_view canonicalKind, const std::string& documentId,
                               const std::string& userId, std::int64_t baseRevision, std::int64_t newRevision,
                               const std::string& mutationId, const std::string& actorInstance,
                               const std::string& createdAt);

// Collects candidate undo-blob hashes referenced by a single `document_undo_entries` row.
// When `blobBaseDir` is non-null, `snapshot_ref` blobs belonging to `image_document`/`sketch`
// are also inspected for nested `ntlayer:<sha256>` hashes.
void collectUndoRowBlobHashes(std::string_view docKind, std::string_view payloadFormat,
                              std::string_view forwardPayload, std::string_view inversePayload,
                              const std::filesystem::path* blobBaseDir,
                              std::unordered_set<std::string>& out);

// Sweeps unreferenced `.nodetool/undo-blobs/<sha256>` files for one project under FolderLock
// (or directly when `folderLockAlreadyHeld` is true), preserving any blob still referenced by
// any remaining `document_undo_entries` row or any active `image_documents` /
// `image_document_versions` / `nodetool_deleted_documents` `ntlayer:<sha256>` ref.
// Hashes in `justRemovedHashes` are swept immediately when no longer live; all other
// unreferenced 64-hex files must be at least `minAge` old before deletion.
// Returns the number of swept files.
std::size_t sweepUnreferencedUndoBlobs(sqlite3* db, const std::filesystem::path& database,
                                       const std::string& userId, const std::string& projectId,
                                       bool folderLockAlreadyHeld = false,
                                       const std::unordered_set<std::string>& justRemovedHashes = {},
                                       std::chrono::seconds minAge = kDefaultUndoBlobGcMinAge);

// Sweeps unreferenced `.nodetool/undo-blobs/<sha256>` files across multiple projects,
// acquiring FolderLock for each project not listed in `alreadyLockedProjects`.
std::size_t sweepUnreferencedUndoBlobsForProjects(sqlite3* db, const std::filesystem::path& database,
                                                  const std::string& userId,
                                                  const std::set<std::string>& projectIds,
                                                  const std::set<std::string>& alreadyLockedProjects = {},
                                                  const std::unordered_set<std::string>& justRemovedHashes = {},
                                                  std::chrono::seconds minAge = kDefaultUndoBlobGcMinAge);

// Shared helpers for cross-store consistency (CPP-61, CPP-64, CPP-66, CPP-124, CPP-140).
bool isLowerHex64(std::string_view s) noexcept;
std::filesystem::path undoBlobDir(const std::filesystem::path& baseDir);
std::string storeUndoBlob(const std::filesystem::path& baseDir, std::string_view bytes);
std::optional<std::string> loadUndoBlob(const std::filesystem::path& baseDir, std::string_view hash);
std::optional<std::string> extractSnapshotBlobHash(std::string_view payload);
void collectNtLayerHashes(std::string_view text, std::unordered_set<std::string>& out);
nlohmann::json queryHistorySummary(sqlite3* db, std::string_view canonicalKind, const std::string& docId);
bool clearUndoHistory(sqlite3* db, std::string_view canonicalKind, const std::string& docId);
bool clearRedoBranch(sqlite3* db, std::string_view canonicalKind, const std::string& docId);
// Resolves the project/workspace folder containing a document's `.nodetool/undo-blobs/` directory.
std::optional<std::filesystem::path> resolveUndoBlobBaseForDoc(sqlite3* db, const std::string& userId,
                                                               std::string_view canonicalKind,
                                                               const std::string& docId);

} // namespace nodetool::daemon::server::documentlive
