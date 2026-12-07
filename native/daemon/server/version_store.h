#pragma once

#include "store_common.h"

#include "nodetool/core/lane.h"
#include "nodetool/core/result.h"
#include "nodetool/daemon/wire/errors.h"
#include "nodetool/daemon/wire/messages.h"
#include "nodetool/core/folder_roots.h"

#include <nlohmann/json.hpp>

#include <chrono>
#include <filesystem>
#include <functional>
#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

// One version of a document in the daemon (daemon-native-store.md, gap C4;
// daemon.md 7.1): get, create, rename, delete and restore for the kinds
// `workflow`, `timeline`, `image_document`, `jsscript` and `application`.
// `documents.versions` of the read store lists them. The rules are those of
// the `versions` procedures of the tRPC routers of the server and of the
// version models: a manual version is a copy of the stored document, any
// version can be deleted, and a restore keeps the revision it replaces as the
// version "Before restore to v<N>". A restore is a save through the native
// save flow (`saves::run`), so every save rule applies to it. Each row is the
// daemon owner's (D2) and its document is inside the `scope` input (5.4).
namespace nodetool::daemon::server {

// One accepted request of the five version methods. A value.
struct VersionRequest {
    std::string method;
    std::string userId;
    // The writer of a restore (D3): the editing instance of the connection.
    std::string editingInstance;
    // The params of the wire, with `scope` for a limited session (5.4).
    nlohmann::json params = nlohmann::json::object();
};

// What the operation ended with. A value, built on the store's thread and read on the IO thread.
struct VersionOutcome {
    std::optional<wire::WireError> error;
    nlohmann::json result = nlohmann::json::object();
    // documents.version: the response payload, JSON.
    std::string payload;
    // The events of a restore. The daemon stamps the writer.
    std::vector<wire::ChangeEvent> events;
};

namespace versions {

// The longest name of a version, in UTF-16 units (`name: z.string().max(200)` of the protocol).
inline constexpr std::size_t kMaxNameLength = 200;

struct Context {
    std::filesystem::path database;
    // The folders the host authorized (D13). A restore writes the project file inside one of them.
    std::vector<std::filesystem::path> roots;
};

// Whether `method` is one of the five version methods.
bool serves(std::string_view method) noexcept;
// Whether `method` answers with a response payload.
bool answersPayload(std::string_view method) noexcept;

// Runs one operation on the write connection `db`. Any thread that owns `db`.
// No exception leaves it: the caller always gets one outcome.
VersionOutcome run(sqlite3* db, const Context& context, const VersionRequest& request);

} // namespace versions

// Thread-safe. `submit` hands the operation to the one store::Worker, which
// owns the write connection. The daemon's write scheduler releases one write
// at a time (D12), so the store never writes while another backend writes.
class VersionStore {
public:
    struct Options {
        std::filesystem::path database;
        // Shared with the daemon, which replaces the set (D13).
        std::shared_ptr<FolderRoots> roots;
    };
    static Result<std::unique_ptr<VersionStore>> open(Options options);
    VersionStore(Options options, std::unique_ptr<store::Worker> worker);
    VersionStore(const VersionStore&) = delete;
    VersionStore& operator=(const VersionStore&) = delete;

    // The scheduler key of a request (D12): the one of the saves of the document.
    static std::string keyOf(const nlohmann::json& params);

    // Runs the operation on the store's thread. `done` runs there, once.
    void submit(VersionRequest request, std::function<void(VersionOutcome)> done);
    // Ends the thread. Complete: it is joined and the connection is closed.
    ShutdownStatus shutdown(std::chrono::steady_clock::time_point deadline);

private:
    const Options m_options;
    // Owned here. The worker owns its thread and the write connection.
    std::unique_ptr<store::Worker> m_worker;
};

} // namespace nodetool::daemon::server
