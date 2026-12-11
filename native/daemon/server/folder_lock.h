#pragma once

#include "save_sql.h"

#include <chrono>
#include <filesystem>
#include <string>

// Project folder lock shared among processes that access the same database
// (folder-lock-file.ts): an exclusive SQLite transaction on the lock's own
// database plus the lock file. Worker thread only.
namespace nodetool::daemon::server::savefiles {

class FolderLock {
public:
    // Waits until `deadline`. held() is false when the lock was not taken.
    FolderLock(const std::filesystem::path& database, const std::string& userId, const std::string& projectId,
               std::chrono::steady_clock::time_point deadline);
    FolderLock(const FolderLock&) = delete;
    FolderLock& operator=(const FolderLock&) = delete;
    ~FolderLock();
    [[nodiscard]] bool held() const noexcept { return m_held; }

private:
    savesql::Db m_os;  // holds the exclusive transaction
    std::filesystem::path m_file;
    std::string m_text;
    bool m_held = false;
};

} // namespace nodetool::daemon::server::savefiles
