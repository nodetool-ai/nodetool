#include "folder_lock.h"

#include "gap_files.h"

#include "nodetool/daemon/transport.h"
#include "nodetool/daemon/wire/paths.h"

#include <algorithm>
#include <array>
#include <charconv>
#include <cmath>
#include <condition_variable>
#include <cstddef>
#include <cstdint>
#include <limits>
#include <mutex>
#include <optional>
#include <string>
#include <string_view>
#include <system_error>
#include <thread>
#include <utility>
#include <vector>

#if defined(_WIN32)
#include "nodetool/daemon/transport_win.h"
#else
#include <cerrno>
#include <csignal>
#include <cstdio>
#include <cstring>
#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>
#if defined(__APPLE__)
#include <sys/sysctl.h>
#include <sys/time.h>
#endif
#endif

namespace nodetool::daemon::server::savefiles {
namespace {

namespace fs = std::filesystem;

constexpr std::size_t kMaxLockFileBytes = 64U * 1024U;

// Owns one open OS file handle to the lock file (native rule #6).
// Single owning thread; touched by the heartbeat thread only while that thread
// runs, and closed by the owning thread only after the heartbeat thread joins.
class LockFileHandle {
public:
    LockFileHandle() noexcept = default;
    LockFileHandle(const LockFileHandle&) = delete;
    LockFileHandle& operator=(const LockFileHandle&) = delete;

#if defined(_WIN32)
    explicit LockFileHandle(HANDLE handle) noexcept
        : m_handle(handle == INVALID_HANDLE_VALUE ? nullptr : handle) {}
    LockFileHandle(LockFileHandle&& other) noexcept : m_handle(std::exchange(other.m_handle, nullptr)) {}
    LockFileHandle& operator=(LockFileHandle&& other) noexcept {
        if (this != &other) {
            close();
            m_handle = std::exchange(other.m_handle, nullptr);
        }
        return *this;
    }
    ~LockFileHandle() { close(); }
    [[nodiscard]] bool valid() const noexcept { return m_handle != nullptr; }
    [[nodiscard]] HANDLE native() const noexcept { return m_handle; }
    void close() noexcept {
        if (m_handle != nullptr) {
            (void)CloseHandle(m_handle);
            m_handle = nullptr;
        }
    }

private:
    HANDLE m_handle = nullptr;
#else
    explicit LockFileHandle(int fd) noexcept : m_fd(fd) {}
    LockFileHandle(LockFileHandle&& other) noexcept : m_fd(std::exchange(other.m_fd, -1)) {}
    LockFileHandle& operator=(LockFileHandle&& other) noexcept {
        if (this != &other) {
            close();
            m_fd = std::exchange(other.m_fd, -1);
        }
        return *this;
    }
    ~LockFileHandle() { close(); }
    [[nodiscard]] bool valid() const noexcept { return m_fd >= 0; }
    [[nodiscard]] int native() const noexcept { return m_fd; }
    void close() noexcept {
        if (m_fd >= 0) {
            (void)::close(m_fd);
            m_fd = -1;
        }
    }

private:
    int m_fd = -1;
#endif
};

struct EntryInfo {
    bool exists = false;
    bool isDirectory = false;
    bool isRegular = false;
    std::uint64_t device = 0;
    std::uint64_t inode = 0;
    double mtimeMs = 0.0;
};

enum class ReadStatus : std::uint8_t { Ok, Oversized, Failed };

struct ReadResult {
    ReadStatus status = ReadStatus::Failed;
    std::string text;
};

#if defined(_WIN32)
constexpr DWORD kShareAll = FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE;

bool writeAllHandle(HANDLE handle, std::string_view data) noexcept {
    std::size_t done = 0;
    while (done < data.size()) {
        DWORD written = 0;
        const DWORD chunk = static_cast<DWORD>(std::min<std::size_t>(data.size() - done, 1U << 20U));
        if (WriteFile(handle, data.data() + done, chunk, &written, nullptr) == 0 || written == 0) {
            return false;
        }
        done += written;
    }
    return true;
}

void touchHandle(const LockFileHandle& handle) noexcept {
    if (!handle.valid()) return;
    FILETIME now{};
    GetSystemTimeAsFileTime(&now);
    (void)SetFileTime(handle.native(), nullptr, &now, &now);
}

EntryInfo statEntryNoFollow(const fs::path& path) noexcept {
    EntryInfo out;
    const transport::win::Win file(CreateFileW(path.c_str(), FILE_READ_ATTRIBUTES, kShareAll, nullptr, OPEN_EXISTING,
                                               FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS, nullptr));
    if (!file.valid()) return out;
    BY_HANDLE_FILE_INFORMATION info{};
    if (GetFileInformationByHandle(file.get(), &info) == 0) return out;
    out.exists = true;
    const bool isReparse = (info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) != 0;
    out.isDirectory = !isReparse && (info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) != 0;
    out.isRegular = !isReparse && (info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) == 0;
    out.device = info.dwVolumeSerialNumber;
    out.inode = (static_cast<std::uint64_t>(info.nFileIndexHigh) << 32U) | info.nFileIndexLow;
    const std::uint64_t ticks =
        (static_cast<std::uint64_t>(info.ftLastWriteTime.dwHighDateTime) << 32U) | info.ftLastWriteTime.dwLowDateTime;
    out.mtimeMs = static_cast<double>(ticks) / 1e4 - 11644473600000.0;
    return out;
}

ReadResult readFileText(const fs::path& path) {
    const transport::win::Win file(CreateFileW(path.c_str(), GENERIC_READ, kShareAll, nullptr, OPEN_EXISTING,
                                               FILE_FLAG_OPEN_REPARSE_POINT, nullptr));
    if (!file.valid()) return {};
    BY_HANDLE_FILE_INFORMATION info{};
    if (GetFileInformationByHandle(file.get(), &info) == 0) return {};
    if ((info.dwFileAttributes & (FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_REPARSE_POINT)) != 0) {
        return {};
    }
    std::string text;
    std::array<char, 4096> buf{};
    while (true) {
        DWORD n = 0;
        if (ReadFile(file.get(), buf.data(), static_cast<DWORD>(buf.size()), &n, nullptr) == 0) {
            return {};
        }
        if (n == 0) break;
        if (text.size() + n > kMaxLockFileBytes) return {ReadStatus::Oversized, {}};
        text.append(buf.data(), n);
    }
    return {ReadStatus::Ok, std::move(text)};
}

struct CreateResult {
    gapfiles::Created status = gapfiles::Created::Failed;
    LockFileHandle handle;
};

CreateResult createExclusiveWithContents(const fs::path& path, std::string_view contents, bool syncData) {
    CreateResult result;
    LockFileHandle file(CreateFileW(path.c_str(), GENERIC_WRITE | FILE_READ_ATTRIBUTES, kShareAll, nullptr, CREATE_NEW,
                                    FILE_ATTRIBUTE_NORMAL, nullptr));
    if (!file.valid()) {
        const DWORD err = GetLastError();
        if (err == ERROR_FILE_EXISTS || err == ERROR_ALREADY_EXISTS) {
            result.status = gapfiles::Created::Exists;
        } else if (err == ERROR_ACCESS_DENIED && statEntryNoFollow(path).isDirectory) {
            // CreateFileW returns ERROR_ACCESS_DENIED (not ERROR_FILE_EXISTS) when a
            // directory (such as a stale legacy .guard directory) occupies `path`.
            result.status = gapfiles::Created::Exists;
        } else {
            result.status = gapfiles::Created::Failed;
        }
        return result;
    }
    if (!writeAllHandle(file.native(), contents) || (syncData && FlushFileBuffers(file.native()) == 0)) {
        file.close();
        (void)gapfiles::unlinkFile(path);
        result.status = gapfiles::Created::Failed;
        return result;
    }
    result.status = gapfiles::Created::Done;
    result.handle = std::move(file);
    return result;
}

std::string currentHostName() {
    DWORD size = 0;
    (void)GetComputerNameExW(ComputerNameDnsHostname, nullptr, &size);
    if (size == 0) return {};
    std::wstring wide(size, L'\0');
    if (GetComputerNameExW(ComputerNameDnsHostname, wide.data(), &size) == 0) return {};
    wide.resize(size);
    if (wide.empty()) return {};
    const int utf8Len = WideCharToMultiByte(CP_UTF8, 0, wide.data(), static_cast<int>(wide.size()), nullptr, 0, nullptr, nullptr);
    if (utf8Len <= 0) return {};
    std::string out(static_cast<std::size_t>(utf8Len), '\0');
    if (WideCharToMultiByte(CP_UTF8, 0, wide.data(), static_cast<int>(wide.size()), out.data(), utf8Len, nullptr, nullptr) !=
        utf8Len) {
        return {};
    }
    return out;
}

bool processIsAlive(std::int64_t pid) noexcept {
    if (pid <= 0 || pid > static_cast<std::int64_t>(std::numeric_limits<DWORD>::max())) return false;
    const transport::win::Win proc(OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, static_cast<DWORD>(pid)));
    if (!proc.valid()) {
        return GetLastError() != ERROR_INVALID_PARAMETER;
    }
    DWORD exitCode = 0;
    if (GetExitCodeProcess(proc.get(), &exitCode) == 0) return true;
    return exitCode == STILL_ACTIVE;
}

enum class RenameResult : std::uint8_t { Done, Missing, Failed };

RenameResult renameEntry(const fs::path& from, const fs::path& to) noexcept {
    if (MoveFileExW(from.c_str(), to.c_str(), 0) != 0) return RenameResult::Done;
    const DWORD err = GetLastError();
    if (err == ERROR_FILE_NOT_FOUND || err == ERROR_PATH_NOT_FOUND) return RenameResult::Missing;
    return RenameResult::Failed;
}

void restoreGuardFile(const fs::path& removedPath, const fs::path& guardPath) noexcept {
    if (CreateHardLinkW(guardPath.c_str(), removedPath.c_str(), nullptr) == 0) {
        const DWORD err = GetLastError();
        if (err != ERROR_ALREADY_EXISTS && err != ERROR_FILE_EXISTS) {
            if (MoveFileExW(removedPath.c_str(), guardPath.c_str(), 0) != 0) return;
        }
    }
    (void)gapfiles::unlinkFile(removedPath);
}

#else

bool writeAllFd(int fd, std::string_view data) noexcept {
    std::size_t done = 0;
    while (done < data.size()) {
        const ssize_t n = ::write(fd, data.data() + done, data.size() - done);
        if (n < 0) {
            if (errno == EINTR) continue;
            return false;
        }
        done += static_cast<std::size_t>(n);
    }
    return true;
}

bool syncFd(int fd) noexcept {
#if defined(__APPLE__)
    if (::fcntl(fd, F_FULLFSYNC) == 0) return true;
    if (errno != ENOTSUP && errno != EINVAL) return false;
#endif
    return ::fsync(fd) == 0;
}

void touchHandle(const LockFileHandle& handle) noexcept {
    if (!handle.valid()) return;
    (void)::futimens(handle.native(), nullptr);
}

EntryInfo statEntryNoFollow(const fs::path& path) noexcept {
    EntryInfo out;
    struct stat info {};
    if (::lstat(path.c_str(), &info) != 0) return out;
    out.exists = true;
    out.isDirectory = S_ISDIR(info.st_mode);
    out.isRegular = S_ISREG(info.st_mode);
    out.device = static_cast<std::uint64_t>(info.st_dev);
    out.inode = static_cast<std::uint64_t>(info.st_ino);
#if defined(__APPLE__)
    const timespec& mtime = info.st_mtimespec;
#else
    const timespec& mtime = info.st_mtim;
#endif
    out.mtimeMs = static_cast<double>(mtime.tv_sec) * 1e3 + static_cast<double>(mtime.tv_nsec) / 1e6;
    return out;
}

ReadResult readFileText(const fs::path& path) {
    const LockFileHandle file(::open(path.c_str(), O_RDONLY | O_NOFOLLOW | O_CLOEXEC | O_NONBLOCK));
    if (!file.valid()) return {};
    struct stat info {};
    if (::fstat(file.native(), &info) != 0 || !S_ISREG(info.st_mode)) return {};
    std::string text;
    std::array<char, 4096> buf{};
    while (true) {
        const ssize_t n = ::read(file.native(), buf.data(), buf.size());
        if (n < 0) {
            if (errno == EINTR) continue;
            return {};
        }
        if (n == 0) break;
        if (text.size() + static_cast<std::size_t>(n) > kMaxLockFileBytes) return {ReadStatus::Oversized, {}};
        text.append(buf.data(), static_cast<std::size_t>(n));
    }
    return {ReadStatus::Ok, std::move(text)};
}

struct CreateResult {
    gapfiles::Created status = gapfiles::Created::Failed;
    LockFileHandle handle;
};

CreateResult createExclusiveWithContents(const fs::path& path, std::string_view contents, bool syncData) {
    CreateResult result;
    LockFileHandle file(::open(path.c_str(), O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0644));
    if (!file.valid()) {
        result.status = (errno == EEXIST) ? gapfiles::Created::Exists : gapfiles::Created::Failed;
        return result;
    }
    if (!writeAllFd(file.native(), contents) || (syncData && !syncFd(file.native()))) {
        file.close();
        (void)gapfiles::unlinkFile(path);
        result.status = gapfiles::Created::Failed;
        return result;
    }
    result.status = gapfiles::Created::Done;
    result.handle = std::move(file);
    return result;
}

std::string currentHostName() {
    std::array<char, 1024> buf{};
    if (::gethostname(buf.data(), buf.size() - 1) != 0) return {};
    buf.back() = '\0';
    return std::string(buf.data());
}

bool processIsAlive(std::int64_t pid) noexcept {
    if (pid <= 0 || pid > static_cast<std::int64_t>(std::numeric_limits<pid_t>::max())) return false;
    return ::kill(static_cast<pid_t>(pid), 0) == 0 || errno == EPERM;
}

enum class RenameResult : std::uint8_t { Done, Missing, Failed };

RenameResult renameEntry(const fs::path& from, const fs::path& to) noexcept {
    if (::rename(from.c_str(), to.c_str()) == 0) return RenameResult::Done;
    return errno == ENOENT ? RenameResult::Missing : RenameResult::Failed;
}

void restoreGuardFile(const fs::path& removedPath, const fs::path& guardPath) noexcept {
    if (::link(removedPath.c_str(), guardPath.c_str()) != 0 && errno != EEXIST) {
        if (::rename(removedPath.c_str(), guardPath.c_str()) == 0) return;
    }
    (void)gapfiles::unlinkFile(removedPath);
}

#endif

std::string currentProcessScope() {
#if defined(__linux__)
    const ReadResult bootRaw = readFileText("/proc/sys/kernel/random/boot_id");
    if (bootRaw.status != ReadStatus::Ok) return {};
    std::string boot = bootRaw.text;
    while (!boot.empty() && (boot.back() == '\n' || boot.back() == '\r' || boot.back() == ' ' || boot.back() == '\t')) {
        boot.pop_back();
    }
    std::size_t start = 0;
    while (start < boot.size() && (boot[start] == '\n' || boot[start] == '\r' || boot[start] == ' ' || boot[start] == '\t')) {
        ++start;
    }
    boot.erase(0, start);
    if (boot.empty()) return {};
    std::error_code ec;
    const fs::path ns = fs::read_symlink("/proc/self/ns/pid", ec);
    if (ec || ns.empty()) return {};
    return "linux:" + boot + ":" + ns.string();
#elif defined(__APPLE__)
    struct timeval boottime {};
    std::array<int, 2> mib{CTL_KERN, KERN_BOOTTIME};
    std::size_t size = sizeof(boottime);
    if (::sysctl(mib.data(), static_cast<unsigned>(mib.size()), &boottime, &size, nullptr, 0) != 0 ||
        size != sizeof(boottime)) {
        return {};
    }
    const double bootSec = static_cast<double>(boottime.tv_sec) + static_cast<double>(boottime.tv_usec) / 1e6;
    const auto bootMinute = static_cast<std::int64_t>(std::floor(bootSec / 60.0 + 0.5));
    return "darwin:" + std::to_string(bootMinute);
#elif defined(_WIN32)
    const double nowSec = static_cast<double>(transport::nowMs()) / 1000.0;
    const double uptimeSec = static_cast<double>(GetTickCount64()) / 1000.0;
    const auto bootMinute = static_cast<std::int64_t>(std::floor((nowSec - uptimeSec) / 60.0 + 0.5));
    return "win32:" + std::to_string(bootMinute);
#else
    return {};
#endif
}

std::optional<std::string> startTimeOf(std::int64_t pid) {
#if defined(__linux__)
    if (pid <= 0) return std::nullopt;
    const ReadResult statRes = readFileText(fs::path("/proc") / std::to_string(pid) / "stat");
    if (statRes.status != ReadStatus::Ok) return std::nullopt;
    const std::size_t closeParen = statRes.text.rfind(')');
    if (closeParen == std::string::npos || closeParen + 2 >= statRes.text.size()) return std::nullopt;
    // The command name in parentheses may hold spaces; field 3 starts at closeParen + 2,
    // and field 22 (starttime) is index 19 (0-based), matching folder-lock-file.ts.
    std::string_view rest(statRes.text);
    rest.remove_prefix(closeParen + 2);
    std::size_t fieldIdx = 0;
    while (true) {
        const std::size_t space = rest.find(' ');
        const std::string_view token = (space == std::string_view::npos) ? rest : rest.substr(0, space);
        if (fieldIdx == 19) {
            std::string value(token);
            while (!value.empty() && (value.back() == '\n' || value.back() == '\r')) value.pop_back();
            if (value.empty()) return std::nullopt;
            return value;
        }
        if (space == std::string_view::npos) return std::nullopt;
        rest.remove_prefix(space + 1);
        ++fieldIdx;
    }
#else
    (void)pid;
    return std::nullopt;
#endif
}

struct LockOwner {
    std::int64_t pid = 0;
    std::string host;
    std::string token;
    std::optional<std::string> scope;
    std::string started;
};

std::string formatOwnerText(const LockOwner& owner) {
    return std::to_string(owner.pid) + "\n" + owner.host + "\n" + owner.token + "\n" +
           (owner.scope.has_value() ? *owner.scope : std::string()) + "\n" + owner.started + "\n";
}

std::optional<LockOwner> parseOwner(std::string_view text) {
    std::vector<std::string_view> lines;
    std::size_t pos = 0;
    while (true) {
        const std::size_t nl = text.find('\n', pos);
        if (nl == std::string_view::npos) {
            lines.push_back(text.substr(pos));
            break;
        }
        lines.push_back(text.substr(pos, nl - pos));
        pos = nl + 1;
        if (lines.size() > 6) return std::nullopt;
    }
    if (lines.size() < 4) return std::nullopt;
    const std::string_view pidText = lines[0];
    const std::string_view host = lines[1];
    const std::string_view token = lines[2];
    if (pidText.empty() || host.empty() || token.empty()) return std::nullopt;
    for (const char c : pidText) {
        if (c < '0' || c > '9') return std::nullopt;
    }
    std::int64_t pid = 0;
    const auto parsed = std::from_chars(pidText.data(), pidText.data() + pidText.size(), pid);
    if (parsed.ec != std::errc{} || parsed.ptr != pidText.data() + pidText.size() || pid <= 0) {
        return std::nullopt;
    }
    // 3-line legacy format: "pid\nhost\ntoken\n"
    if (lines.size() == 4 && lines[3].empty()) {
        return LockOwner{pid, std::string(host), std::string(token), std::nullopt, {}};
    }
    // 5-line format: "pid\nhost\ntoken\nscope\nstarted\n"
    if (lines.size() == 6 && lines[5].empty()) {
        return LockOwner{pid, std::string(host), std::string(token), std::string(lines[3]), std::string(lines[4])};
    }
    return std::nullopt;
}

enum class OwnerState : std::uint8_t { Exited, Running, Unknown };

OwnerState ownerProcessState(const LockOwner& owner, std::string_view host, std::string_view scope) {
    if (host.empty() || owner.host != host || !owner.scope.has_value() || owner.scope->empty()) {
        return OwnerState::Unknown;
    }
    if (scope.empty() || *owner.scope != scope) {
        return OwnerState::Unknown;
    }
    if (!processIsAlive(owner.pid)) {
        return OwnerState::Exited;
    }
    if (owner.started.empty()) {
        return OwnerState::Unknown;
    }
    const auto started = startTimeOf(owner.pid);
    if (!started.has_value()) {
        return OwnerState::Unknown;
    }
    return *started == owner.started ? OwnerState::Running : OwnerState::Exited;
}

struct GoneSnapshot {
    std::uint64_t device = 0;
    std::uint64_t inode = 0;
    bool oversized = false;
    std::string text;
    friend bool operator==(const GoneSnapshot&, const GoneSnapshot&) = default;
};

std::optional<GoneSnapshot> goneOwner(const fs::path& lockPath, std::string_view host, std::string_view scope,
                                      std::chrono::milliseconds staleWindow) {
    const EntryInfo info = statEntryNoFollow(lockPath);
    if (!info.exists || !info.isRegular) return std::nullopt;
    const ReadResult read = readFileText(lockPath);
    if (read.status == ReadStatus::Failed) return std::nullopt;
    if (read.status == ReadStatus::Oversized) {
        const double ageMs = static_cast<double>(transport::nowMs()) - info.mtimeMs;
        if (ageMs > static_cast<double>(staleWindow.count())) {
            return GoneSnapshot{info.device, info.inode, true, {}};
        }
        return std::nullopt;
    }
    const auto owner = parseOwner(read.text);
    const OwnerState state = owner.has_value() ? ownerProcessState(*owner, host, scope) : OwnerState::Unknown;
    if (state == OwnerState::Exited) {
        return GoneSnapshot{info.device, info.inode, false, read.text};
    }
    if (state == OwnerState::Running) {
        return std::nullopt;
    }
    const double ageMs = static_cast<double>(transport::nowMs()) - info.mtimeMs;
    if (ageMs > static_cast<double>(staleWindow.count())) {
        return GoneSnapshot{info.device, info.inode, false, read.text};
    }
    return std::nullopt;
}

struct GuardSeen {
    bool directory = false;
    bool hasIdentity = false;
    bool oversized = false;
    std::uint64_t device = 0;
    std::uint64_t inode = 0;
    std::optional<std::string> text;
    double mtimeMs = 0.0;
};

std::optional<GuardSeen> seeGuard(const fs::path& guardPath) {
    const EntryInfo info = statEntryNoFollow(guardPath);
    if (!info.exists) return std::nullopt;
    if (info.isDirectory) {
        return GuardSeen{true, true, false, info.device, info.inode, std::nullopt, info.mtimeMs};
    }
    if (!info.isRegular) return std::nullopt;
    const ReadResult read = readFileText(guardPath);
    if (read.status == ReadStatus::Failed) return std::nullopt;
    if (read.status == ReadStatus::Oversized) {
        return GuardSeen{false, true, true, info.device, info.inode, std::nullopt, info.mtimeMs};
    }
    return GuardSeen{false, true, false, info.device, info.inode, read.text, info.mtimeMs};
}

// Removes `guardPath` only if it still matches `expected`, renaming it to a
// unique name first so a newly created guard from another process is restored
// rather than deleted (matching folder-lock-file.ts removeGuard).
bool removeGuard(const fs::path& guardPath, const GuardSeen& expected) {
    fs::path removedPath = guardPath;
    removedPath += "." + transport::randomHex32() + ".removed";
    const RenameResult moved = renameEntry(guardPath, removedPath);
    if (moved == RenameResult::Missing) return true;
    if (moved == RenameResult::Failed) return false;

    const EntryInfo info = statEntryNoFollow(removedPath);
    if (!info.exists) return true;
    const bool sameFile = !expected.hasIdentity || (info.device == expected.device && info.inode == expected.inode);
    if (info.isDirectory) {
        if (expected.directory && sameFile) {
            (void)gapfiles::removeEmptyDirectory(removedPath);
            return true;
        }
        // Foreign legacy directory guard: restore without clobbering a newer guard.
        const auto restored = gapfiles::renameExclusive(removedPath, guardPath);
        if (restored == gapfiles::Renamed::Done) return false;
        if (restored == gapfiles::Renamed::Refused && renameEntry(removedPath, guardPath) == RenameResult::Done) {
            return false;
        }
        (void)gapfiles::removeEmptyDirectory(removedPath);
        return false;
    }
    if (!expected.directory && sameFile && info.isRegular) {
        const ReadResult read = readFileText(removedPath);
        const bool matched =
            (expected.oversized && read.status == ReadStatus::Oversized) ||
            (!expected.oversized && read.status == ReadStatus::Ok && expected.text.has_value() &&
             read.text == *expected.text);
        if (matched) {
            (void)gapfiles::unlinkFile(removedPath);
            return true;
        }
    }
    restoreGuardFile(removedPath, guardPath);
    return false;
}

template <typename Fn>
bool underGuard(const fs::path& guardPath, std::chrono::milliseconds guardStale,
                std::chrono::steady_clock::time_point deadline, Fn&& task) {
    const std::string token = transport::randomHex32();
    bool retriedStaleWithoutSleep = false;
    while (true) {
        const CreateResult created = createExclusiveWithContents(guardPath, token, false);
        if (created.status == gapfiles::Created::Done) {
            break;
        }
        if (created.status == gapfiles::Created::Failed) {
            return false;
        }
        const auto seen = seeGuard(guardPath);
        if (seen.has_value()) {
            const double ageMs = static_cast<double>(transport::nowMs()) - seen->mtimeMs;
            if (ageMs > static_cast<double>(guardStale.count())) {
                if (removeGuard(guardPath, *seen) && !retriedStaleWithoutSleep) {
                    retriedStaleWithoutSleep = true;
                    if (std::chrono::steady_clock::now() >= deadline) return false;
                    continue;
                }
            }
        }
        const auto now = std::chrono::steady_clock::now();
        if (now >= deadline) return false;
        retriedStaleWithoutSleep = false;
        const auto remaining = std::chrono::duration_cast<std::chrono::milliseconds>(deadline - now);
        std::this_thread::sleep_for(std::min(std::chrono::milliseconds(5), std::max(std::chrono::milliseconds(1), remaining)));
    }
    struct GuardReleaser {
        const fs::path& path;
        const std::string& token;
        ~GuardReleaser() {
            try {
                (void)removeGuard(path, GuardSeen{false, false, false, 0, 0, token, 0.0});
            } catch (...) {  // NOLINT(bugprone-empty-catch): a guard left behind expires after guardStale
            }
        }
    } releaser{guardPath, token};
    task();
    return true;
}

bool takeOverIfGone(const fs::path& lockPath, const fs::path& guardPath, std::string_view host, std::string_view scope,
                    const FolderLockOptions& options, std::chrono::steady_clock::time_point deadline) {
    const auto seen = goneOwner(lockPath, host, scope, options.stale);
    if (!seen.has_value()) return false;
    bool removed = false;
    (void)underGuard(guardPath, options.guardStale, deadline, [&] {
        // Re-check under the guard so a lock newly acquired in the meantime is never unlinked.
        if (goneOwner(lockPath, host, scope, options.stale) != seen) return;
        removed = gapfiles::unlinkFile(lockPath);
    });
    return removed;
}

} // namespace

// Shared between FolderLock and its heartbeat thread (native rules #1, #10, #12).
// Thread safety: `stop` is guarded by `mutex` and signaled via `cv`.
// `handle` is initialized before the heartbeat thread starts, read only by the
// heartbeat thread while running, and closed by the owning thread only after
// `m_heartbeatThread.join()`.
struct FolderLock::HeartbeatState {
    std::mutex mutex;
    std::condition_variable cv;
    bool stop = false;
    LockFileHandle handle;

    explicit HeartbeatState(LockFileHandle h) noexcept : handle(std::move(h)) {}
};

FolderLock::FolderLock(const fs::path& database, const std::string& userId, const std::string& projectId,
                       std::chrono::steady_clock::time_point deadline, FolderLockOptions options)
    : m_options(options) {
    fs::path directory = database;
    directory += ".locks";
    std::error_code ec;
    fs::create_directories(directory, ec);
    std::string key = userId;
    key.push_back('\0');
    key += projectId;
    m_file = directory / (wire::sha256Hex(key).substr(0, 40) + ".lock");
    m_guard = m_file;
    m_guard += ".guard";
    fs::path osPath = m_file;
    osPath += ".sqlite";

    // The operating system frees this lock when the process ends.
    sqlite3* raw = nullptr;
    // NOLINTNEXTLINE(bugprone-signed-bitwise): the open flags of SQLite are int macros
    const int flags = SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE | SQLITE_OPEN_NOMUTEX;
    const int rc = sqlite3_open_v2(wire::pathUtf8(osPath).c_str(), &raw, flags, nullptr);
    m_os.reset(raw);
    if (rc != SQLITE_OK) {
        m_os.reset();
        return;
    }
    const auto left = [&] {
        return std::max<std::int64_t>(
            0, std::chrono::duration_cast<std::chrono::milliseconds>(deadline - std::chrono::steady_clock::now()).count());
    };
    (void)sqlite3_busy_timeout(raw, static_cast<int>(std::min<std::int64_t>(left(), 600000)));
    if (!savesql::exec(raw, "BEGIN EXCLUSIVE")) {
        m_os.reset();
        return;
    }

    auto releaseOs = [&] {
        if (m_os) {
            (void)savesql::exec(m_os.get(), "ROLLBACK");
            m_os.reset();
        }
    };

    const std::string host = currentHostName();
    const std::string scope = currentProcessScope();
    const std::int64_t selfPid = transport::selfPid();
    const LockOwner owner{
        selfPid,
        host.empty() ? std::string("unknown") : host,
        transport::randomHex32(),
        scope,
        startTimeOf(selfPid).value_or(std::string()),
    };
    m_text = formatOwnerText(owner);

    auto wait = std::chrono::milliseconds(5);
    bool retriedTakeoverWithoutSleep = false;
    while (true) {
        CreateResult created = createExclusiveWithContents(m_file, m_text, true);
        if (created.status == gapfiles::Created::Done) {
            std::shared_ptr<HeartbeatState> state;
            try {
                state = std::make_shared<HeartbeatState>(std::move(created.handle));
                if (m_options.heartbeat > std::chrono::milliseconds(0)) {
                    const auto interval = m_options.heartbeat;
                    m_heartbeatThread = std::thread([state, interval] {
                        std::unique_lock<std::mutex> lock(state->mutex);
                        while (!state->stop) {
                            if (state->cv.wait_for(lock, interval, [&] { return state->stop; })) {
                                break;
                            }
                            lock.unlock();
                            touchHandle(state->handle);
                            lock.lock();
                        }
                    });
                }
            } catch (...) {
                if (state) {
                    state->handle.close();
                } else {
                    created.handle.close();
                }
                const auto cleanupDeadline = std::chrono::steady_clock::now() + std::chrono::seconds(2);
                (void)underGuard(m_guard, m_options.guardStale, cleanupDeadline, [&] {
                    const ReadResult cur = readFileText(m_file);
                    if (cur.status == ReadStatus::Ok && cur.text == m_text) {
                        (void)gapfiles::unlinkFile(m_file);
                    }
                });
                releaseOs();
                return;
            }
            m_heartbeat = std::move(state);
            m_held = true;
            return;
        }
        if (created.status == gapfiles::Created::Exists) {
            if (takeOverIfGone(m_file, m_guard, host, scope, m_options, deadline) && !retriedTakeoverWithoutSleep) {
                retriedTakeoverWithoutSleep = true;
                if (left() == 0) {
                    releaseOs();
                    return;
                }
                continue;
            }
        }
        const std::int64_t remainingMs = left();
        if (remainingMs == 0) {
            releaseOs();
            return;
        }
        retriedTakeoverWithoutSleep = false;
        std::this_thread::sleep_for(std::min(wait, std::chrono::milliseconds(remainingMs)));
        wait = std::min(wait * 2, std::chrono::milliseconds(200));
    }
}

FolderLock::~FolderLock() {
    if (m_heartbeat && m_heartbeatThread.joinable()) {
        {
            std::lock_guard<std::mutex> lock(m_heartbeat->mutex);
            m_heartbeat->stop = true;
        }
        m_heartbeat->cv.notify_one();
        m_heartbeatThread.join();
    }
    if (m_heartbeat) {
        m_heartbeat->handle.close();
    }
    try {
        if (m_held) {
            const auto releaseDeadline =
                std::chrono::steady_clock::now() +
                std::max(m_options.guardStale + std::chrono::milliseconds(2000), std::chrono::milliseconds(2000));
            (void)underGuard(m_guard, m_options.guardStale, releaseDeadline, [&] {
                for (int attempt = 0; attempt < 3; ++attempt) {
                    const ReadResult cur = readFileText(m_file);
                    if (cur.status != ReadStatus::Ok || cur.text != m_text) return;
                    if (gapfiles::unlinkFile(m_file)) return;
                    std::this_thread::sleep_for(std::chrono::milliseconds(5));
                }
            });
        }
    } catch (...) {  // NOLINT(bugprone-empty-catch): a lock file that stays is taken over as a stale one
    }
    if (m_os) (void)savesql::exec(m_os.get(), "ROLLBACK");
}

} // namespace nodetool::daemon::server::savefiles
