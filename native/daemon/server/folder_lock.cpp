#include "folder_lock.h"

#include "gap_files.h"

#include "nodetool/daemon/transport.h"
#include "nodetool/daemon/wire/paths.h"

#include <algorithm>
#include <fstream>
#include <optional>
#include <sstream>
#include <thread>

namespace nodetool::daemon::server::savefiles {
namespace {

namespace fs = std::filesystem;

// A lock file this old belongs to a process that ended (folder-lock-file.ts).
constexpr std::chrono::seconds kStaleLock{15};

std::optional<std::string> readLockFile(const fs::path& path) {
    std::ifstream in(path, std::ios::binary);
    if (!in) return std::nullopt;
    std::ostringstream text;
    text << in.rdbuf();
    return text.str();
}

} // namespace

FolderLock::FolderLock(const fs::path& database, const std::string& userId, const std::string& projectId,
                       std::chrono::steady_clock::time_point deadline) {
    fs::path directory = database;
    directory += ".locks";
    std::error_code ec;
    fs::create_directories(directory, ec);
    std::string key = userId;
    key.push_back('\0');
    key += projectId;
    m_file = directory / (wire::sha256Hex(key).substr(0, 40) + ".lock");
    fs::path osPath = m_file;
    osPath += ".sqlite";

    // The operating system frees this lock when the process ends.
    sqlite3* raw = nullptr;
    // NOLINTNEXTLINE(bugprone-signed-bitwise): the open flags of SQLite are int macros
    const int flags = SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE | SQLITE_OPEN_NOMUTEX;
    const int rc = sqlite3_open_v2(wire::pathUtf8(osPath).c_str(), &raw, flags, nullptr);
    m_os.reset(raw);
    if (rc != SQLITE_OK) return;
    const auto left = [&] {
        return std::max<std::int64_t>(0, std::chrono::duration_cast<std::chrono::milliseconds>(deadline - std::chrono::steady_clock::now()).count());
    };
    (void)sqlite3_busy_timeout(raw, static_cast<int>(std::min<std::int64_t>(left(), 600000)));
    if (!savesql::exec(raw, "BEGIN EXCLUSIVE")) return;

    auto releaseOs = [&] {
        if (m_os) {
            (void)savesql::exec(m_os.get(), "ROLLBACK");
            m_os.reset();
        }
    };
    m_text = std::to_string(transport::selfPid()) + "\n" + "daemon\n" + transport::randomHex32() + "\n" + "daemon\n" +
             std::to_string(transport::nowMs()) + "\n";
    auto wait = std::chrono::milliseconds(5);
    bool retriedStaleWithoutSleep = false;
    while (true) {
        const auto created = gapfiles::createExclusive(m_file);
        if (created == gapfiles::Created::Done) {
            if (gapfiles::writeFileAtomic(m_file, m_text)) {
                m_held = true;
                return;
            }
            (void)gapfiles::unlinkFile(m_file);
        } else if (created == gapfiles::Created::Exists) {
            // The holder of a fresh lock file is a process without the system lock, which heartbeats the file.
            ec.clear();
            const auto written = fs::last_write_time(m_file, ec);
            if (!ec && fs::file_time_type::clock::now() - written > kStaleLock) {
                if (gapfiles::unlinkFile(m_file) && !retriedStaleWithoutSleep) {
                    retriedStaleWithoutSleep = true;
                    if (left() == 0) {
                        releaseOs();
                        return;
                    }
                    continue;
                }
            }
        }
        const std::int64_t remainingMs = left();
        if (remainingMs == 0) {
            releaseOs();
            return;
        }
        retriedStaleWithoutSleep = false;
        std::this_thread::sleep_for(std::min(wait, std::chrono::milliseconds(remainingMs)));
        wait = std::min(wait * 2, std::chrono::milliseconds(200));
    }
}

FolderLock::~FolderLock() {
    try {
        if (m_held && readLockFile(m_file) == std::optional<std::string>(m_text)) gapfiles::removeFile(m_file);
    } catch (...) {  // NOLINT(bugprone-empty-catch): a lock file that stays is taken over as a stale one
    }
    if (m_os) (void)savesql::exec(m_os.get(), "ROLLBACK");
}

} // namespace nodetool::daemon::server::savefiles
