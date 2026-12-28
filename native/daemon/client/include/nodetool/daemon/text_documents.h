#pragma once

#include "nodetool/daemon/client.h"

#include <optional>
#include <string>
#include <string_view>

// Markdown documents and their versions over the daemon (daemon.md 7.5,
// document editor PRD R11). A Markdown document is a text asset, so `id` is an
// asset id, the full one or its 12-character prefix. Stateless free functions:
// each sends one request on `client` and is safe on any thread. The Op
// completes on the client's IO thread.
namespace nodetool::daemon {

// The capability a v2 daemon serving generic text-document writes/versions lists in its welcome.
inline constexpr std::string_view kTextDocumentsCapability = wire::capability::kStoreGeneric;

// Why a write keeps the content it replaces. A value.
struct TextCause {
    // `agent_turn`, `workflow_run`, `manual`, `autosave` or `restore`.
    std::string saveType;
    // The turn or the job. Writes with one id keep one version. Empty: none.
    std::string causeId;
};

// One write of a document. A value.
struct TextWrite {
    std::string id;
    // The new Markdown, UTF-8.
    std::string markdown;
    // Nullopt: no version is kept.
    std::optional<TextCause> cause;
    // The `updated_at` the caller read. A row that differs answers Conflict
    // with the current value in Error::subject. Empty: no compare.
    std::string expectedUpdatedAt;
    // Optional SHA-256 hex of the raw file bytes the caller read (matching
    // `revision.contentHash` returned by writes). An empty string expects the
    // file to be absent; nullopt falls back to validating recorded asset
    // workspace metadata when `expectedUpdatedAt` is non-empty.
    std::optional<std::string> expectedContentHash = std::nullopt;
};

// `assets.writeText`: the version of the replaced content when the cause is
// due one, then the bytes of the file. Result `{revision: {updatedAt, contentHash}, version}`,
// where `version` is the version the write took, or null.
Op<Reply> writeTextDocument(Client& client, TextWrite write);
// `assets.textVersions`: `{versions: [{version, name, save_type, cause_id, created_at, content_hash}]}`, newest first.
Op<Bytes> textDocumentVersions(Client& client, std::string id);
// `assets.textVersion`: one version with its `content`.
Op<Bytes> textDocumentVersion(Client& client, std::string id, int version);
// `assets.createTextVersion`: the content of the file as a version. `saveType`
// is `manual`, `autosave` or `agent_turn`. Result `{version}`, null when an
// automatic version would repeat the newest one.
Op<Reply> createTextDocumentVersion(Client& client, std::string id, std::string saveType = "manual",
                                    std::optional<std::string> name = std::nullopt);
// `assets.renameTextVersion`. Nullopt clears the name. Result `{version}`.
Op<Reply> renameTextDocumentVersion(Client& client, std::string id, int version, std::optional<std::string> name);
// `assets.deleteTextVersion`. Result `{deletedVersion}`.
Op<Reply> deleteTextDocumentVersion(Client& client, std::string id, int version);
// `assets.restoreTextVersion`: keeps a draft no version holds, writes the
// version to the file and records it as the newest version. Result
// `{restoredVersion, latestVersion, revision: {updatedAt}, changed}`.
Op<Reply> restoreTextDocumentVersion(Client& client, std::string id, int version);

} // namespace nodetool::daemon
