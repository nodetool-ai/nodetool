#pragma once

#include "store_common.h"

#include "nodetool/core/lane.h"
#include "nodetool/core/result.h"
#include "nodetool/daemon/wire/errors.h"
#include "nodetool/daemon/wire/messages.h"
#include "nodetool/core/folder_roots.h"

#include <chrono>
#include <cstdint>
#include <filesystem>
#include <functional>
#include <memory>
#include <optional>
#include <string>
#include <vector>

// The C++ save of the daemon (Q25, daemon-native-store.md "Save flow"):
// documents.save for every document kind, with no QuickJS guest.
namespace nodetool::daemon::server {

// One accepted documents.save. A value.
struct SaveRequest {
    std::string userId;
    std::string kind;  // the wire kind
    std::string id;
    std::string baseUpdatedAt;
    std::string mutationId;
    std::string editingInstance;
    // The save input: the JSON body of the request.
    std::string payload;
    // The session's project scope (5.4).
    bool scopeAll = true;
    std::vector<std::string> scopeProjects;
    // A restore of this version number (documents.restoreVersion). The save
    // keeps the stored revision as the version "Before restore to v<N>" in its
    // transaction (keepBeforeRestore of save-rules.ts), in place of the D3 version.
    std::optional<std::int64_t> restoreOf;
};

// One step after the commit that failed. The save stays saved.
struct SaveReport {
    std::string step;
    std::string message;
};

// What a save ended with. A value, built on the store's worker and read on the IO thread.
struct SaveOutcome {
    std::optional<wire::WireError> error;
    std::string updatedAt;
    std::int64_t schemaVersion = 0;  // 0: the kind records none
    std::string projectId;           // as the row stores it
    bool replayed = false;
    std::vector<SaveReport> afterCommit;
    // The events of the commit. The daemon stamps the writer.
    std::vector<wire::ChangeEvent> events;
};

namespace saves {
// Runs one save on `db`: phases 1 to 3. Any thread that owns `db`.
struct Context {
    std::filesystem::path database;
    std::vector<std::filesystem::path> roots;
    // Fault hooks: runs after the commit and before phase 3.
    std::function<void(const SaveRequest&)> afterCommit;
};
SaveOutcome run(sqlite3* db, const Context& context, const SaveRequest& request);
} // namespace saves

// Thread-safe. `submit` and the hook setters hand work to the one worker, a
// store::Worker that owns the SQLite write connection. The daemon's write
// scheduler releases one save at a time and never while another backend
// writes (D12), so the worker is the serial write lane of the design.
class SaveStore {
public:
    struct Options {
        std::filesystem::path database;
        // The folders the host authorized (D13). Shared with the daemon, which replaces the set.
        std::shared_ptr<FolderRoots> roots;
    };
    static Result<std::unique_ptr<SaveStore>> open(Options options);
    ~SaveStore();
    SaveStore(const SaveStore&) = delete;
    SaveStore& operator=(const SaveStore&) = delete;

    // Whether the store saves documents of the wire kind `kind`.
    static bool serves(std::string_view kind) noexcept;
    // Runs the save on the worker. `done` runs there, once.
    void submit(SaveRequest request, std::function<void(SaveOutcome)> done);

    // Fault hooks of 9.3. The process ends after the commit of the save with this mutationId.
    void crashAfterCommit(std::string mutationId);
    // The next save waits this long between its commit and phase 3.
    void holdAfterCommit(std::uint32_t ms);

    // Ends the worker and closes the connection. Complete: the worker is joined.
    ShutdownStatus shutdown(std::chrono::steady_clock::time_point deadline);

    struct Hooks;
    SaveStore(Options options, std::unique_ptr<store::Worker> worker);

private:
    Options m_options;
    // Shared with the jobs on the worker, which read it after the commit.
    std::shared_ptr<Hooks> m_hooks;
    // Owned here. It owns the thread and the connection.
    std::unique_ptr<store::Worker> m_worker;
};

} // namespace nodetool::daemon::server
