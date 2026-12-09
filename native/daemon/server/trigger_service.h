#pragma once

#include "trigger_store.h"

#include "nodetool/core/lane.h"
#include "nodetool/core/result.h"
#include "nodetool/daemon/wire/errors.h"
#include "nodetool/daemon/wire/messages.h"

#include <nlohmann/json.hpp>

#include <atomic>
#include <chrono>
#include <filesystem>
#include <functional>
#include <memory>
#include <optional>
#include <string>
#include <vector>

namespace nodetool::daemon::server {

struct TriggerRpcOutcome {
    std::string payload;
    std::optional<wire::WireError> error;
    std::vector<wire::ChangeEvent> events;
};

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
};

struct TriggerJobResult {
    std::string status = "failed"; // "completed" | "failed" | "cancelled"
    std::optional<std::string> error;
};

// Owns background trigger scheduling, file-watching, durable input dispatch,
// child `nodetool-graph-runner` process supervision, and trigger RPCs.
// Thread-safe: public methods may be called from the daemon IO thread or tests;
// all SQLite work runs exclusively on the service's single worker thread.
class TriggerService {
public:
    using ClockFn = std::function<std::int64_t()>;
    using JobRunnerFn = std::function<TriggerJobResult(const TriggerJobSpec&, const std::atomic<bool>& cancelFlag)>;
    using EventCallback = std::function<void(wire::ChangeEvent)>;

    struct Options {
        std::filesystem::path database;
        std::filesystem::path dataDir;
        std::filesystem::path graphRunner;
        std::chrono::milliseconds sweepInterval{5000};
        bool backgroundSweeps = true;
        ClockFn nowMs;
        JobRunnerFn jobRunner;
        EventCallback onEvent;
    };

    static Result<std::unique_ptr<TriggerService>> open(Options options);
    ~TriggerService();

    TriggerService(const TriggerService&) = delete;
    TriggerService& operator=(const TriggerService&) = delete;

    // Wakes the background worker to refresh armed-trigger state and run a sweep.
    void notify();

    // True when at least one trigger registration is enabled or a triggered job is running.
    // Used by Daemon to inhibit the idle-exit timer while schedules or jobs are active.
    [[nodiscard]] bool hasActiveWork() const noexcept;

    // Async RPC entry points (invoked from Daemon IO thread; callback runs on worker thread).
    void listByWorkflow(std::string userId, std::string workflowId, std::function<void(TriggerRpcOutcome)> done);
    void listRunning(std::string userId, std::function<void(TriggerRpcOutcome)> done);
    void startTrigger(std::string userId, std::string id, std::function<void(TriggerRpcOutcome)> done);
    void stopTrigger(std::string userId, std::string id, std::function<void(TriggerRpcOutcome)> done);
    void fireTrigger(std::string userId, std::string registrationId, nlohmann::json payload, std::optional<std::string> idempotencyKey,
                     std::function<void(TriggerRpcOutcome)> done);
    void cancelJob(std::string userId, std::string jobId, std::function<void(TriggerRpcOutcome)> done);

    // Runs one synchronous sweep+dispatch cycle and waits for all accepted jobs to settle (for tests).
    void runSweepNowForTest();
    void waitForIdleForTest(std::chrono::milliseconds timeout = std::chrono::seconds(10));

    // Stops sweeps, cancels active child jobs, joins worker & job threads, and closes SQLite.
    ShutdownStatus shutdown(std::chrono::steady_clock::time_point deadline);

    // Discovers the `nodetool-graph-runner` executable path if none was explicitly provided.
    static std::filesystem::path discoverGraphRunner(const std::filesystem::path& explicitPath = {});

    struct Impl;

private:
    explicit TriggerService(std::unique_ptr<Impl> impl);
    std::unique_ptr<Impl> m_impl;
};

} // namespace nodetool::daemon::server
