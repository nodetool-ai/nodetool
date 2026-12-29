#pragma once

#include "nodetool/core/result.h"
#include "nodetool/daemon/wire/messages.h"

#include <chrono>
#include <cstdint>
#include <filesystem>
#include <span>
#include <string>

// `nodetool-daemon serve` (daemon.md sections 4, 6 and 11.1).
namespace nodetool::daemon::server {

// Immutable after parse.
struct ServeOptions {
    std::filesystem::path database;
    // The inherited status descriptor of 6.2. -1: none.
    int statusFd = -1;
    // 0 disables the idle exit.
    std::chrono::milliseconds idleTimeout{30000};
    // nodetool-migrate (section 8). Empty: the helper beside this executable.
    std::filesystem::path migrateHelper;
    // The longest run of the helper, after which it is stopped: migration_failed.
    std::chrono::milliseconds migrateTimeout{600000};
    wire::Limits limits;
    // The all-clients rule of 4.7.
    std::uint64_t globalCapBytes = 512ULL << 20U;
    std::uint64_t globalResumeBytes = 384ULL << 20U;
    std::uint64_t globalSmallBytes = 1ULL << 20U;
    // Global cap across all connections' incomplete inbound frame buffers (D-PERF-1).
    std::uint64_t globalInboundCapBytes = 256ULL << 20U;
    std::chrono::milliseconds stallTimeout{30000};
    // Step 4 of the exit (6.3).
    std::chrono::milliseconds writeWait{60000};
    // Trigger scheduler & runner options (triggers.v1, T7).
    bool disableTriggers = false;
    std::filesystem::path schedulerPath;
    std::filesystem::path graphRunner;
    std::string pythonWorkerUrl;
    std::string pythonWorkerToken;
    std::string pythonWorkerCmd;
    std::chrono::milliseconds triggerSweepInterval{5000};
    // Runtime table descriptors & expected migrations (T1). Empty: locate in modules/descriptors.json.
    std::filesystem::path descriptorsPath;
    // Interactive SQL transaction lease timeouts (sql.v1, T8).
    std::chrono::milliseconds sqlTxIdleTimeout{5000};
    std::chrono::milliseconds sqlTxMaxDuration{30000};
    // Optional vector database path override (Q6). Empty: VECTORSTORE_DB_PATH then <dataDir>/vectorstore.db.
    std::filesystem::path vectorDatabase;
};

// The arguments after `serve`. Invalid: an unknown flag, a missing value or no --database.
Result<ServeOptions> parseServeArgs(std::span<const std::string> args);

// Runs the daemon on the calling thread, which becomes the IO thread, and
// returns the process exit status.
int serve(ServeOptions options);

// The client subcommands (section 12): they connect as a trusted client.
int runCall(std::span<const std::string> args);
int runWatch(std::span<const std::string> args);
int runStatus(std::span<const std::string> args);
int runStop(std::span<const std::string> args);

} // namespace nodetool::daemon::server
