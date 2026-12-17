#pragma once

#include "nodetool/daemon/client.h"
#include "nodetool/documents/documents.h"

#include <optional>
#include <string>
#include <string_view>

// One version of a document over the daemon (daemon.md 7.1, gap C4 of
// daemon-native-store.md), for the kinds that keep versions: workflow,
// timeline, image document, JS script and application. `id` is the full
// document id or its 12-character prefix. `documentVersions` of client.h lists
// them. Stateless free functions: each sends one request on `client` and is
// safe on any thread. The Op completes on the client's IO thread.
namespace nodetool::daemon {

// The capability a v2 daemon serving generic document versions lists in its welcome.
inline constexpr std::string_view kDocumentVersionsCapability = wire::capability::kStoreGeneric;

// `documents.version`: the version row with the copy of the document it holds
// (`document`, or `graph` for a workflow).
Op<Bytes> documentVersion(Client& client, documents::DocumentKind kind, std::string id, int version);
// `documents.createVersion`: the stored document as a manual version. Result `{version}`.
Op<Reply> createDocumentVersion(Client& client, documents::DocumentKind kind, std::string id, std::optional<std::string> name = std::nullopt);
// `documents.renameVersion`. Nullopt or a blank name clears the name. Result `{version}`.
Op<Reply> renameDocumentVersion(Client& client, documents::DocumentKind kind, std::string id, int version, std::optional<std::string> name);
// `documents.deleteVersion`. Result `{deletedVersion}`.
Op<Reply> deleteDocumentVersion(Client& client, documents::DocumentKind kind, std::string id, int version);
// `documents.restoreVersion`: a save of the version on the stored revision. The
// revision it replaces stays as the version "Before restore to v<N>". Result
// `{restoredVersion, revision: {updatedAt, schemaVersion}, projectId, afterCommit}`.
// `editingInstance` is the writer of the restore, as of a save. Empty: the instance of the connection.
Op<Reply> restoreDocumentVersion(Client& client, documents::DocumentKind kind, std::string id, int version, std::string editingInstance = {});

} // namespace nodetool::daemon
