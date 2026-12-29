#pragma once

#include "scheduler_store.h"

#include "nodetool/core/lane.h"
#include "nodetool/core/result.h"
#include "nodetool/daemon/wire/errors.h"

#include <nlohmann/json.hpp>

#include <atomic>
#include <chrono>
#include <cstddef>
#include <cstdint>
#include <filesystem>
#include <functional>
#include <memory>
#include <optional>
#include <string>

// Standalone trigger scheduler, file-watcher, and job dispatcher (T7).
// Backed by SchedulerStore over nodetool::daemon::Client (no direct SQLite).
namespace nodetool::daemon::scheduler {

namespace detail {

template <typename FileClock>
concept HasFileClockToSys = requires(typename FileClock::time_point tp) { FileClock::to_sys(tp); };

#if defined(__cpp_lib_chrono) && __cpp_lib_chrono >= 201907L
template <typename FileClock>
concept HasClockCastToSys = requires(typename FileClock::time_point tp) {
    std::chrono::clock_cast<std::chrono::system_clock>(tp);
};
#else
template <typename FileClock>
concept HasClockCastToSys = false;
#endif

// Dependent-clock file-time conversion template (ASTRA-R3-CORE-1): keeps `FileClock::to_sys`
// and `clock_cast` dependent inside `if constexpr` so MSVC (which lacks `file_clock::to_sys`)
// discards the unavailable branch cleanly and compiles without error.
template <typename FileClock>
std::optional<std::int64_t> fileTimePointToSysEpochMs(typename FileClock::time_point ft) {
    using namespace std::chrono;
    if constexpr (HasFileClockToSys<FileClock>) {
        const auto sysTp = time_point_cast<milliseconds>(FileClock::to_sys(ft));
        return sysTp.time_since_epoch().count();
    }
#if defined(__cpp_lib_chrono) && __cpp_lib_chrono >= 201907L
    else if constexpr (HasClockCastToSys<FileClock>) {
        const auto sysTp = time_point_cast<milliseconds>(clock_cast<system_clock>(ft));
        return sysTp.time_since_epoch().count();
    }
#endif
    else {
        (void)ft;
        return std::nullopt;
    }
}

} // namespace detail

// Value job specification transferred from SchedulerService::Impl::workerThread to a job thread.
struct TriggerJobSpec {
    std::string jobId;
    std::string userId;
    std::string workflowId;
    std::string projectId;
    std::string workflowName;
    std::string graphJson;
    nlohmann::json params = nlohmann::json::object();
    nlohmann::json triggerEvent = nlohmann::json::object();
    std::filesystem::path dataDir;
    std::filesystem::path graphRunner;
    std::string pythonWorkerUrl;
    std::string pythonWorkerToken;
    std::string pythonWorkerCmd;
};

// Value result returned from a job thread to SchedulerService::Impl::workerThread.
struct TriggerJobResult {
    std::string status = "completed"; // "completed" | "failed" | "cancelled"
    std::optional<std::string> error;
};

// Value RPC outcome delivered to caller callbacks from SchedulerService::Impl::workerThread.
struct TriggerRpcOutcome {
    std::optional<wire::WireError> error;
    nlohmann::json result = nlohmann::json::object();
    bool active = false;
};

using JobRunnerFn = std::function<TriggerJobResult(const TriggerJobSpec&, const std::atomic<bool>& cancelFlag)>;

// Thread-safe: public methods post to the single internal worker thread via
// Impl::queueMutex; activeJobCount, hasEnabledTriggers, availabilityKnown, and
// stopRequested are atomic.
class SchedulerService {
public:
    // Value configuration constructed on the opening thread, moved into Impl in
    // SchedulerService::open(), and read-only thereafter (Rule 9, ASTRA-R4-CORE-22).
    // `clientForUser` and `nowMs` may be invoked on the opening thread during startup
    // reconciliation and on workerThread during steady-state execution; `jobRunner`
    // runs on per-job threads; `onActiveChanged` runs on workerThread.
    struct Options {
        // Shared with SchedulerService::Impl so worker operations never touch a destroyed
        // Client after a timed-out shutdown (Rule 1, ASTRA-R3-CORE-5).
        std::shared_ptr<Client> client;
        std::function<std::shared_ptr<Client>(const std::string& userId)> clientForUser;
        std::filesystem::path dataDir;
        std::filesystem::path graphRunner;
        std::string pythonWorkerUrl;
        std::string pythonWorkerToken;
        std::string pythonWorkerCmd;
        std::chrono::milliseconds sweepInterval{5000};
        // Coalescing window for rapid notify() pokes (SCH-PERF-1).
        std::chrono::milliseconds notifyCoalesceDelay{100};
        bool backgroundSweeps = true;
        // True when the caller holds the exclusive data-folder scheduler.lock (SCH-LOCK-8),
        // allowing startup reconciliation to skip only selfPid regardless of PID reuse.
        bool ownsExclusiveLock = false;
        // Global concurrent job limit (0 = auto-computed safely from RLIMIT_NOFILE, SCH-LOCK-6).
        std::size_t maxConcurrentJobs = 0;
        std::function<std::int64_t()> nowMs;
        JobRunnerFn jobRunner;
        std::function<void(bool active)> onActiveChanged;
        // Maximum directory entries per file-watch scan before marking the scan truncated.
        std::size_t fileWatchSnapshotCap = 10000;
        // Test-only hooks invoked around the W2-2 launch fence:
        // - onBeforeCommitLaunchForTest: after spawning the fenced runner and before markJobRunning.
        // - onBeforeReleaseFenceForTest: after markJobRunning persists the PID and before claiming/releasing the fence.
        // - onAfterReleaseFenceForTest: after releasing the fence and before finalizing the launch claim.
        // - forceReleaseFenceFailureForTest: simulates a failed releaseLaunchFence() signal.
        std::function<void(std::int64_t runnerPid)> onBeforeCommitLaunchForTest;
        std::function<void(std::int64_t runnerPid)> onBeforeReleaseFenceForTest;
        std::function<void(std::int64_t runnerPid)> onAfterReleaseFenceForTest;
        bool forceReleaseFenceFailureForTest = false;
#if defined(NODETOOL_DAEMON_TEST_HOOKS)
        // Deterministic boundary hooks compiled only when NODETOOL_DAEMON_TEST_HOOKS=1:
        // - onBeforeFinalFenceDecisionForTest: after claimInputForLaunch and immediately before the
        //   jobsMutex-serialized final shutdown check + launch-fence release (ASTRA-R4-CORE-3).
        // - onBeforeParseSubprocessResultForTest: on the job thread after the subprocess exits and
        //   pipes are drained, immediately before parseRunnerOutput() (ASTRA-R4-CORE-4).
        // - onAfterPostSettlementBeforeFinishedForTest: on the job thread after postSettlement() and
        //   before publishing finishedFlag = true (ASTRA-R4-CORE-16).
        // - onBeforeDueSweepCheckForTest: on workerThread immediately before checking whether a due
        //   coalesced notify sweep can run or must defer to queued tasks (ASTRA-R4-CORE-20).
        // - startupAvailabilityProbeFailuresForTest: if > 0, simulates that many initial
        //   hasAnyEnabledTriggers() failures to verify unknown startup state preservation (ASTRA-R4-CORE-1).
        std::function<void(std::int64_t runnerPid)> onBeforeFinalFenceDecisionForTest;
        std::function<void()> onBeforeParseSubprocessResultForTest;
        std::function<void()> onAfterPostSettlementBeforeFinishedForTest;
        std::function<void()> onBeforeDueSweepCheckForTest;
        std::shared_ptr<std::atomic<int>> startupAvailabilityProbeFailuresForTest;
#endif
    };

    struct Impl;

    static Result<std::unique_ptr<SchedulerService>> open(Options options);
    static std::filesystem::path discoverGraphRunner(const std::filesystem::path& explicitPath = {});

    explicit SchedulerService(std::shared_ptr<Impl> impl);
    ~SchedulerService();
    SchedulerService(const SchedulerService&) = delete;
    SchedulerService& operator=(const SchedulerService&) = delete;

    void notify();
    [[nodiscard]] bool hasActiveWork() const noexcept;

    void handleRpc(std::string method, std::string userId, nlohmann::json params,
                   std::function<void(TriggerRpcOutcome)> done);

    void listByWorkflow(std::string userId, std::string workflowId, std::function<void(TriggerRpcOutcome)> done);
    void listRunning(std::string userId, std::function<void(TriggerRpcOutcome)> done);
    void startTrigger(std::string userId, std::string id, std::function<void(TriggerRpcOutcome)> done);
    void stopTrigger(std::string userId, std::string id, std::function<void(TriggerRpcOutcome)> done);
    void fireTrigger(std::string userId, std::string registrationId, nlohmann::json payload,
                     std::optional<std::string> idempotencyKey, std::function<void(TriggerRpcOutcome)> done);
    void cancelJob(std::string userId, std::string jobId, std::function<void(TriggerRpcOutcome)> done);

    bool runSweepNowForTest(std::chrono::milliseconds timeout = std::chrono::milliseconds(15000));
    bool waitForIdleForTest(std::chrono::milliseconds timeout = std::chrono::milliseconds(10000));

    ShutdownStatus shutdown(std::chrono::steady_clock::time_point deadline);

private:
    std::shared_ptr<Impl> m_impl;
};

} // namespace nodetool::daemon::scheduler
