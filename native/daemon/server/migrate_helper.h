#pragma once

#include <nodetool/core/result.h>

#include <chrono>
#include <filesystem>
#include <string>
#include <vector>

// The start of nodetool-migrate (daemon.md section 8): the daemon keeps
// writer.lock, holds no SQLite connection, and waits for the helper's exit.
// Free functions with no state. They block the calling thread, which is the
// thread of serve() before any worker exists.
namespace nodetool::daemon::server {

// The longest run of the helper. A migration with data transforms on a large
// database takes minutes, so the limit only ends a helper that hangs.
inline constexpr std::chrono::milliseconds kMigrateTimeout{600000};

struct MigrateRun {
    // Empty: findMigrateHelper().
    std::filesystem::path helper;
    std::filesystem::path database;
    // The instanceId of the caller's holder record in writer.lock.
    std::string instanceId;
    std::chrono::milliseconds timeout = kMigrateTimeout;
};

// nodetool-migrate beside this executable, or empty.
std::filesystem::path findMigrateHelper();

// Starts `helper --database <database> --parent-locked <instanceId>` as a
// child and waits for its exit. Any other end than exit status 0 is an
// Errc::Internal with the subject "migration_failed": the helper is missing,
// it cannot start, it fails, it refuses, a signal ends it, or it runs past
// `timeout`, in which case it is killed and reaped first. The child has ended
// when this returns, so no process holds the database for the caller's lock.
Result<void> runMigrateHelper(const MigrateRun& run);

namespace detail {

// The end of one helper process. `output` is the end of its stdout and stderr.
struct HelperEnd {
    bool started = false;
    bool timedOut = false;
    // The exit status, or -1 when a signal or a kill ended the process.
    int status = -1;
    std::string output;
    std::string error;  // why it did not start
};

// Runs `argv` with stdin on the null device, stdout and stderr on one pipe,
// and no other inherited handle. Kills and reaps the child at `deadline`.
// migrate_helper_posix.cpp and migrate_helper_win.cpp.
HelperEnd runHelperProcess(const std::filesystem::path& helper, const std::vector<std::string>& args,
                           std::chrono::steady_clock::time_point deadline);

} // namespace detail

} // namespace nodetool::daemon::server
