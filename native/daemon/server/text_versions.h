#pragma once

#include "store_common.h"

#include "nodetool/core/lane.h"
#include "nodetool/core/result.h"
#include "nodetool/daemon/wire/errors.h"
#include "nodetool/daemon/wire/messages.h"
#include "nodetool/module_runtime.h"

#include <nlohmann/json.hpp>

#include <chrono>
#include <filesystem>
#include <functional>
#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

// The versions of Markdown documents in the daemon (document editor PRD R11,
// daemon.md 7.8). A Markdown document is a text asset: a row of
// `nodetool_assets` and a file in its project folder. A version is a whole
// copy of the Markdown in `text_document_versions`. The rules are those of
// text-documents.ts of asset-services and of the TextDocumentVersion model:
// a write with a cause keeps the content it replaces, one version for each
// cause id, an automatic write keeps no copy the newest version holds, and the
// newest 20 autosave versions stay.
namespace nodetool::daemon::server {

// One accepted request of the seven text version methods. A value.
struct TextVersionRequest {
    std::string method;
    std::string userId;
    // The params of the wire, with `scope` for a limited session (5.4).
    nlohmann::json params = nlohmann::json::object();
    // assets.writeText: the new Markdown, UTF-8.
    std::string payload;
};

// What the operation ended with. A value, built on the store's thread and read on the IO thread.
struct TextVersionOutcome {
    std::optional<wire::WireError> error;
    nlohmann::json result = nlohmann::json::object();
    // assets.textVersions and assets.textVersion: the response payload, JSON.
    std::string payload;
    // The events of the commit. The daemon stamps the writer.
    std::vector<wire::ChangeEvent> events;
};

namespace textversions {

// Autosave versions kept for each document (KEPT_AUTOSAVE_VERSIONS of asset-services).
inline constexpr int kKeptAutosaves = 20;

struct Context {
    std::filesystem::path database;
    // The folders the host authorized (D13). A document's project folder is inside one of them.
    std::vector<std::filesystem::path> roots;
};

// Whether `method` is one of the seven text version methods.
bool serves(std::string_view method) noexcept;
// Whether `method` takes the Markdown as its request payload.
bool takesPayload(std::string_view method) noexcept;
// Whether `method` answers with a response payload.
bool answersPayload(std::string_view method) noexcept;

// Runs one operation on the write connection `db`. Any thread that owns `db`.
// A write takes the project's folder lock, then one transaction: the version
// rows, the file and the asset row commit together, and a failed commit puts
// the bytes of the file back.
TextVersionOutcome run(sqlite3* db, const Context& context, const TextVersionRequest& request);

// Deletes every version of an asset (TextDocumentVersion.deleteForAsset). For
// a connection that removes an asset row with `PRAGMA foreign_keys` off, where
// the declared cascade does not run. Throws store::Refusal on an SQL error.
void removeForAsset(sqlite3* db, const std::string& assetId);

// Whether the bytes are UTF-8. The daemon checks the Markdown of a write before it travels as JSON text.
bool isUtf8(std::string_view bytes);

// The text a UTF-8 decoder of the server reads from the bytes of a file
// (TextDecoder): no leading byte order mark, and U+FFFD for each sequence that
// is not UTF-8. Pure function.
std::string decodeUtf8(std::string_view bytes);

} // namespace textversions

// Thread-safe. `submit` hands the operation to the one store::Worker, which
// owns the write connection. The daemon's write scheduler releases one write
// at a time (D12), so the store never writes while another backend writes.
class TextVersionStore {
public:
    struct Options {
        std::filesystem::path database;
        // Shared with the daemon, which replaces the set (D13).
        std::shared_ptr<gr::FolderRoots> roots;
    };
    static Result<std::unique_ptr<TextVersionStore>> open(Options options);
    TextVersionStore(Options options, std::unique_ptr<store::Worker> worker);
    TextVersionStore(const TextVersionStore&) = delete;
    TextVersionStore& operator=(const TextVersionStore&) = delete;

    // The scheduler key of a request (D12): the one of the asset writes.
    static std::string keyOf(const nlohmann::json& params);

    // Runs the operation on the store's thread. `done` runs there, once.
    void submit(TextVersionRequest request, std::function<void(TextVersionOutcome)> done);
    // Ends the thread. Complete: it is joined and the connection is closed.
    ShutdownStatus shutdown(std::chrono::steady_clock::time_point deadline);

private:
    const Options m_options;
    // Owned here. The worker owns its thread and the write connection.
    std::unique_ptr<store::Worker> m_worker;
};

} // namespace nodetool::daemon::server
