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

inline constexpr std::string_view kDaemonVersion = "0.1.0";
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

// One JSON line on the status channel, then the channel closes (6.2). The
// descriptor is taken over. -1: no channel, nothing is written.
void sendLaunchResult(int statusFd, const nlohmann::json& result) noexcept;

// Writes <dbDir>/daemon.json through a temporary file and a rename, mode 0600.
Result<void> writeDaemonRecord(const std::filesystem::path& dbDir, const wire::DaemonRecord& record);

// The service modules: NODETOOL_MODULE_DIR, then ../Resources/modules on
// macOS, then `modules` beside the executable. No Qt call.
std::filesystem::path findModuleDir();

// <dbDir>/logs/daemon.log, rotated at 10 MiB with two files kept. IO thread only.
class Log {
public:
    explicit Log(const std::filesystem::path& dbDir);
    void line(std::string_view level, std::string_view text);

private:
    void rotateIfLarge();
    std::filesystem::path m_path;
    std::ofstream m_out;
    std::size_t m_written = 0;
};

} // namespace nodetool::daemon::server
