#pragma once

#include "nodetool/core/lane.h"
#include "nodetool/core/result.h"
#include "nodetool/daemon/wire/errors.h"

#include <nlohmann/json.hpp>

#include <chrono>
#include <cstdint>
#include <filesystem>
#include <functional>
#include <memory>
#include <optional>
#include <string>

// Supervises the standalone `nodetool-scheduler` child process and forwards
// `triggers.v1` RPCs to it (docs/plans/native-apps/daemon-generic-store.md section 4, T7).
// Guarantees at most one active scheduler per data folder, restarts with backoff
// after unexpected exit while the daemon is serving, and settles pending RPCs
// with an error if the scheduler exits before replying.
namespace nodetool::daemon::server {

struct TriggerRpcOutcome {
    std::optional<wire::WireError> error;
    nlohmann::json result = nlohmann::json::object();
};

// Thread-safe: public methods synchronize with the supervisor thread via
// Impl::mutex and the wake pipe/event; status accessors use atomics.
class SchedulerSupervisor {
public:
    struct Options {
        std::filesystem::path database;
        std::filesystem::path schedulerPath;
        std::filesystem::path graphRunner;
        std::string pythonWorkerUrl;
        std::string pythonWorkerToken;
        std::string pythonWorkerCmd;
        std::chrono::milliseconds sweepInterval{5000};
        std::chrono::milliseconds idleExitGrace{300};
        bool backgroundSweeps = true;
    };

    struct Impl;

    static std::filesystem::path discoverScheduler(const std::filesystem::path& explicitPath = {});
    static std::filesystem::path discoverGraphRunner(const std::filesystem::path& explicitPath = {});
    static std::filesystem::path discoverGuestBundle(const std::filesystem::path& runnerPath);
    static Result<std::unique_ptr<SchedulerSupervisor>> create(Options options);

    explicit SchedulerSupervisor(std::unique_ptr<Impl> impl);
    ~SchedulerSupervisor();
    SchedulerSupervisor(const SchedulerSupervisor&) = delete;
    SchedulerSupervisor& operator=(const SchedulerSupervisor&) = delete;

    // Launches the initial scheduler instance on daemon startup to resume
    // any already-enabled trigger registrations. Safe to call once when the
    // daemon listener is ready to accept connections.
    void startInitial();

    // Forwards one trigger RPC to `nodetool-scheduler`, starting it on demand
    // if it exited cleanly while idle. `done` is invoked exactly once on the
    // supervisor thread (callers should hop to the IO thread via Mailbox).
    void forwardRpc(std::string method, std::string userId, nlohmann::json params,
                    std::function<void(TriggerRpcOutcome)> done);

    // Pokes a currently running scheduler to run a sweep cycle immediately.
    void notify();

    // True while enabled triggers/jobs are active, RPCs are pending, or a
    // crash-recovery restart is scheduled.
    [[nodiscard]] bool hasActiveWork() const noexcept;

    // PID of the currently running scheduler child process, or 0 if stopped.
    [[nodiscard]] std::int64_t schedulerPid() const noexcept;

    // Non-blocking drain hook called from Daemon::beginDrain(): prevents new
    // spawns/restarts, asks any running scheduler to shut down, and settles
    // pending RPCs with ShuttingDown.
    void beginDrain();

    // Stops the scheduler child process, joins the supervisor thread, and
    // settles any remaining pending RPCs with ShuttingDown.
    // Reentrant calls from callbacks running on the supervisor thread publish
    // the stop request and return TimedOut without waiting for or joining
    // themselves; an external owner performs the join and publishes completion.
    ShutdownStatus shutdown(std::chrono::steady_clock::time_point deadline);

private:
    std::unique_ptr<Impl> m_impl;
};

} // namespace nodetool::daemon::server
