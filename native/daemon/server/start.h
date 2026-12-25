#pragma once

#include "nodetool/daemon/transport.h"

#include <nodetool/datastore/writer_lock.h>

#include <nlohmann/json.hpp>

#include <chrono>
#include <filesystem>
#include <fstream>
#include <string>
#include <string_view>

// The start decisions and the per-folder files of daemon.md 6.1 and 6.2.
namespace nodetool::daemon::server {

inline constexpr std::string_view kDaemonVersion = "0.2.1";
inline constexpr std::string_view kNodeServerAppName = "nodetool-server";

// Process exit statuses of `serve`.
inline constexpr int kExitOk = 0;
inline constexpr int kExitUsage = 2;
inline constexpr int kExitDrainTimedOut = 3;
inline constexpr int kExitNotOwner = 4;   // lost_race, other_database, server_owns, busy
inline constexpr int kExitSchemaTooNew = 5;
inline constexpr int kExitStartFailed = 6;  // migration_failed and every other start failure

// The launch result for a lock another process holds, decided from the holder
// record alone (D2). For a Node server it reads server.instance.json for up to
// `recordWait`, because Node writes that record after its migration.
nlohmann::json launchResultForHolder(const datastore::LockHolder& holder, const transport::Endpoint& endpoint,
                                     std::chrono::milliseconds recordWait = std::chrono::seconds(2));

// The daemon's end of the status channel that `--status <value>` names (6.2),
// as a C runtime descriptor. On POSIX the value is the number of the inherited
// pipe descriptor. On Windows it is the 32 hex characters of the launcher's
// named pipe, which this opens. start_posix.cpp and start_win.cpp.
Result<int> openStatusChannel(const std::string& value);

// Closes every descriptor above 2 that this process inherited, except
// `keep`, the status channel. Linux only: a daemon that a Node sidecar starts
// there inherits each descriptor that lacks FD_CLOEXEC. The launchers of
// macOS and Windows pass only stdio and the status channel, so the call does
// nothing there. `serve` calls it first, before the daemon opens a file.
// start_posix.cpp and start_win.cpp.
void closeInheritedDescriptors(int keep) noexcept;

// One JSON line on the status channel, then the channel closes (6.2). The
// descriptor is taken over. -1: no channel, nothing is written.
void sendLaunchResult(int statusFd, const nlohmann::json& result) noexcept;

// Writes <dbDir>/daemon.json through a temporary file and a rename (6.1).
// POSIX: mode 0600. Windows: a reparse point at either name is refused, and
// the replacement waits out a reader that holds the old record.
// start_posix.cpp and start_win.cpp.
Result<void> writeDaemonRecord(const std::filesystem::path& dbDir, const wire::DaemonRecord& record);
// Reads <dbDir>/daemon.json for diagnostics. The open shares read, write and
// delete, so it never blocks a replacement. Unauthorized: the record's owner
// is not the current user. NotFound: no record.
Result<wire::DaemonRecord> readDaemonRecord(const std::filesystem::path& dbDir);
// Step 2 of the exit (6.3).
void removeDaemonRecord(const std::filesystem::path& dbDir) noexcept;

// <dbDir>/logs/daemon.log, rotated at 10 MiB with two files kept. IO thread only.
class Log {
public:
    explicit Log(const std::filesystem::path& dbDir);
    ~Log();
    Log(const Log&) = delete;
    Log& operator=(const Log&) = delete;
    void line(std::string_view level, std::string_view text, bool sync = false);
    void flush();
    void flushIfDue(std::chrono::steady_clock::time_point now);

private:
    void rotateIfLarge();
    std::filesystem::path m_path;
    std::ofstream m_out;
    std::size_t m_written = 0;
    std::size_t m_unflushedBytes = 0;
    bool m_dirty = false;
    std::chrono::steady_clock::time_point m_lastFlush = std::chrono::steady_clock::now();
};

} // namespace nodetool::daemon::server
