#pragma once

#include "file_batch.h"
#include "nodetool/core/lane.h"
#include "nodetool/core/result.h"
#include "nodetool/daemon/wire/errors.h"
#include "nodetool/daemon/wire/messages.h"

#include <nlohmann/json.hpp>

#include <chrono>
#include <cstdint>
#include <filesystem>
#include <functional>
#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <thread>
#include <vector>

// The C++ store of the gap operations (daemon.md D11, 4.8, 7.5, 7.6, step S5):
// the writes that have no lane procedure. It owns one SQLite write connection
// and the file handoff of an asset import with its recovery journal.
namespace nodetool::daemon::server {

namespace assetmanage { class DraftAssetReferences; }

// One accepted gap operation. A value.
struct GapRequest {
    std::uint64_t connection = 0;
    std::string method;
    std::string userId;
    nlohmann::json params = nlohmann::json::object();
    bool trusted = false;
    std::shared_ptr<assetmanage::DraftAssetReferences> drafts;
    std::string payload;
    // Session asset-write part grants for untrusted sessions (trusted sessions implicitly hold both).
    bool canWriteBytes = false;
    bool canWriteMetadata = false;
};

// What a gap operation ended with. A value, built on the store's worker and
// read on the IO thread.
struct GapOutcome {
    std::optional<wire::WireError> error;
    nlohmann::json result = nlohmann::json::object();
    // A read procedure whose answer is the response payload: the row as
    // rows.get returns it. Empty: no read lookup; `responsePayload` (if non-empty)
    // is sent directly as the response payload bytes.
    std::string payloadProcedure;
    std::string payloadInput;
    std::string responsePayload;
    // The events of the commit. The daemon stamps the writer.
    std::vector<wire::ChangeEvent> events;
    // documents.rename: the lane's `save` runs with this base revision.
    std::string baseUpdatedAt;
};

// Where an import can end the process, for tst_daemon_gaps (4.8).
// BeforeCopyTarget and AfterCopyTarget are on the copy path: before the target
// is created, and after it, before the journal has its identity.
enum class ImportCrash : std::uint8_t { None, BeforePublish, BeforeCopyTarget, AfterCopyTarget, AfterPublish, AfterRow };

// Thread-safe. `submit`, `connectionClosed` and the hook setters hand a job to
// the one worker through a mutex-guarded queue. The worker, a std::jthread
// this object owns, holds the SQLite connection and the handle table, and
// runs one job at a time. The daemon's write scheduler releases one gap
// operation at a time and never while the write lane writes (D12).
class GapStore {
public:
    struct Options {
        std::filesystem::path database;
        // The daemon's instance id, written to each journal entry.
        std::string instanceId;
    };

    // Opens the write connection, runs the recovery of 4.8 and starts the worker.
    static Result<std::unique_ptr<GapStore>> open(Options options);
    ~GapStore();
    GapStore(const GapStore&) = delete;
    GapStore& operator=(const GapStore&) = delete;

    // Whether the store serves `method`.
    static bool serves(std::string_view method) noexcept;
    // The scheduler key of a request (D12).
    static std::string keyOf(std::string_view method, const nlohmann::json& params);

    [[nodiscard]] std::shared_ptr<const assetmanage::DraftAssetReferences> drafts() const;

    // Runs the request on the worker. `done` runs there, once.
    void submit(GapRequest request, std::function<void(GapOutcome)> done);
    // Removes the handles of a closed connection that reached no import (4.8, sweep).
    void connectionClosed(std::uint64_t connection);

    // Thread-safe lookup of a live staged handle (N3).
    struct StagedHandleInfo {
        std::string userId;
        std::filesystem::path folder;
        std::filesystem::path staging;
        std::filesystem::path journal;
        gapfiles::DirIdentity folderIdentity;
    };
    [[nodiscard]] std::optional<StagedHandleInfo> lookupStaged(std::string_view handle) const;
    // Removes a staged handle from the in-memory registry after durable publication.
    void consumeStaged(std::string handle);

    // Returns thread-safe staging registry callbacks backed by weak_ptr<Shared> (N3, rule 12).
    [[nodiscard]] filebatch::StagedRegistry stagedRegistry() const;

    // Fault hooks. They act on the next import.
    void refuseExclusiveRename(bool refuse);
    void crashImportAt(ImportCrash point);

    // Ends the worker and closes the connection. Complete: the worker is joined.
    ShutdownStatus shutdown(std::chrono::steady_clock::time_point deadline);

    struct Shared;
    GapStore(std::shared_ptr<Shared> shared, std::jthread worker);

private:
    // Shared with the worker thread, which holds it until it has ended.
    std::shared_ptr<Shared> m_shared;
    // Joined in shutdown(). After TimedOut the daemon ends the process and never destroys it.
    std::jthread m_worker;
};

} // namespace nodetool::daemon::server
