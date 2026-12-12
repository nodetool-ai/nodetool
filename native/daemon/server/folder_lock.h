#pragma once

#include "save_sql.h"

#include <chrono>
#include <filesystem>
#include <memory>
#include <string>
#include <thread>

// Project folder lock shared among processes that access the same database
// (folder-lock-file.ts): an exclusive SQLite transaction on the lock's own
// database plus the lock file, guard-file takeover/release, and mtime heartbeat.
// Thread affinity: owning worker thread for construction and destruction; an
// internal heartbeat thread touches the open lock handle while held and is
// woken and joined in ~FolderLock().
namespace nodetool::daemon::server::savefiles {

struct FolderLockOptions {
    std::chrono::milliseconds heartbeat{2000};
    std::chrono::milliseconds stale{15000};
    std::chrono::milliseconds guardStale{5000};
};

class FolderLock {
public:
    // Waits until `deadline`. held() is false when the lock was not taken.
    FolderLock(const std::filesystem::path& database, const std::string& userId, const std::string& projectId,
               std::chrono::steady_clock::time_point deadline, FolderLockOptions options = {});
    FolderLock(const FolderLock&) = delete;
    FolderLock& operator=(const FolderLock&) = delete;
    ~FolderLock();
    [[nodiscard]] bool held() const noexcept { return m_held; }
    [[nodiscard]] const std::filesystem::path& lockFile() const noexcept { return m_file; }

private:
    struct HeartbeatState;

    savesql::Db m_os;  // holds the exclusive transaction
    std::filesystem::path m_file;
    std::filesystem::path m_guard;
    std::string m_text;
    FolderLockOptions m_options;
    // Shared with m_heartbeatThread so the thread never captures raw `this` (native rules #1, #12).
    std::shared_ptr<HeartbeatState> m_heartbeat;
    std::thread m_heartbeatThread;
    bool m_held = false;
};

} // namespace nodetool::daemon::server::savefiles
