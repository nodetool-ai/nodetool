#pragma once

#include "nodetool/core/result.h"

#include <nlohmann/json.hpp>

#include <atomic>
#include <chrono>
#include <filesystem>
#include <memory>
#include <string>
#include <vector>

// The detached start of daemon.md 6.2 and its status channel: one interface
// with a file per platform. launch_posix.cpp forks twice and reads an
// inherited pipe. launch_win.cpp has the two start paths of Windows and reads
// a named pipe with a random name.
namespace nodetool::daemon::detail {

// The launcher's end of one status channel. One owning thread.
class StatusChannel {
public:
    StatusChannel() = default;
    StatusChannel(const StatusChannel&) = delete;
    StatusChannel& operator=(const StatusChannel&) = delete;
    virtual ~StatusChannel() = default;
    // One JSON line, or null when the channel closes with no line: the daemon
    // died. Offline at `deadline`, Cancelled when `stop` is set.
    virtual Result<nlohmann::json> read(std::chrono::steady_clock::time_point deadline, const std::atomic<bool>& stop) = 0;
};

// Starts `binary serve --database <database> --status <channel> <extra>`
// detached: the daemon outlives this process and is not its child.
Result<std::unique_ptr<StatusChannel>> spawnDetached(const std::filesystem::path& binary, const std::filesystem::path& database,
                                                     const std::vector<std::string>& extra);

// The text a status channel carried, as a launch result. Null: no line.
inline nlohmann::json parseLaunchLine(std::string line) {
    if (const auto end = line.find('\n'); end != std::string::npos) line.resize(end);
    if (line.empty()) return nullptr;
    nlohmann::json parsed = nlohmann::json::parse(line, nullptr, false);
    if (!parsed.is_object()) return nullptr;
    return parsed;
}

} // namespace nodetool::daemon::detail
