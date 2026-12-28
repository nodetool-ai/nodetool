#include <nodetool/datastore/writer_lock.h>

#include <nlohmann/json.hpp>

#include <array>
#include <chrono>
#include <cstdint>
#include <optional>
#include <string>
#include <system_error>
#include <thread>
#include <utility>

#ifdef _WIN32
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>
#else
#include <cerrno>
#include <fcntl.h>
#include <sys/file.h>
#include <sys/stat.h>
#include <unistd.h>
#endif

namespace nodetool::datastore {
namespace {

std::int64_t currentPid() noexcept {
#ifdef _WIN32
    return static_cast<std::int64_t>(::GetCurrentProcessId());
#else
    return static_cast<std::int64_t>(::getpid());
#endif
}

std::int64_t nowMs() noexcept {
    return std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::system_clock::now().time_since_epoch())
        .count();
}

// `database` and `draining` are additive: a reader that does not know them
// ignores them (packages/config/src/writer-lock.ts, WriterLockHolderRecord).
std::string buildLockMetadata(const LockRecord& record, std::int64_t acquiredAtMs) {
    nlohmann::json payload = {
        {"pid", currentPid()},
        {"acquiredAtMs", acquiredAtMs},
    };
    if (!record.instanceId.empty()) {
        payload["instanceId"] = record.instanceId;
    }
    if (!record.appName.empty()) {
        payload["appName"] = record.appName;
    }
    if (!record.database.empty()) {
        payload["database"] = record.database;
    }
    if (record.draining) {
        payload["draining"] = true;
    }
    return payload.dump() + "\n";
}

LockHolder parseHolder(const std::string& holderRaw) {
    LockHolder holder;
    if (holderRaw.empty()) return holder;
    const auto parsed = nlohmann::json::parse(holderRaw, nullptr, false);
    if (!parsed.is_object()) return holder;
    const auto text = [&parsed](const char* key) {
        const auto it = parsed.find(key);
        return it != parsed.end() && it->is_string() ? it->get<std::string>() : std::string();
    };
    if (const auto it = parsed.find("pid"); it != parsed.end() && it->is_number_integer()) {
        const auto value = it->get<std::int64_t>();
        if (value > 0) holder.pid = value;
    }
    holder.instanceId = text("instanceId");
    holder.appName = text("appName");
    holder.database = text("database");
    if (const auto it = parsed.find("draining"); it != parsed.end() && it->is_boolean()) {
        holder.draining = it->get<bool>();
    }
    return holder;
}

std::string formatLockedErrorMessage(const std::string& holderRaw) {
    std::string appName;
    std::optional<std::int64_t> pid;
    if (!holderRaw.empty()) {
        const auto parsed = nlohmann::json::parse(holderRaw, nullptr, false);
        if (parsed.is_object()) {
            if (const auto it = parsed.find("appName"); it != parsed.end() && it->is_string()) {
                appName = it->get<std::string>();
            }
            if (const auto it = parsed.find("pid"); it != parsed.end() && it->is_number_integer()) {
                const auto value = it->get<std::int64_t>();
                if (value > 0) pid = value;
            }
        }
    }
    if (!appName.empty() && pid.has_value()) {
        return "Database is already open in another app (" + appName + ", PID " + std::to_string(*pid) +
               "). Close the other app and try again.";
    }
    if (pid.has_value()) {
        return "Database is already open in another app (PID " + std::to_string(*pid) +
               "). Close the other app and try again.";
    }
    return "Database is already open in another app. Close the other app and try again.";
}

std::string trimDiagnostic(std::string text) {
    while (!text.empty() && (text.back() == '\n' || text.back() == '\r' || text.back() == ' ' || text.back() == '\t')) {
        text.pop_back();
    }
    return text;
}

#ifndef _WIN32

// Non-copyable, non-movable RAII owner for one POSIX file descriptor during
// acquire(), readHolder(), and readActiveHolder(). Calling thread only.
class ScopedFd {
public:
    explicit ScopedFd(int fd = -1) noexcept : m_fd(fd) {}
    ~ScopedFd() {
        if (m_fd >= 0) (void)::close(m_fd);
    }
    ScopedFd(const ScopedFd&) = delete;
    ScopedFd& operator=(const ScopedFd&) = delete;
    ScopedFd(ScopedFd&&) = delete;
    ScopedFd& operator=(ScopedFd&&) = delete;

    int get() const noexcept { return m_fd; }
    int release() noexcept { return std::exchange(m_fd, -1); }

private:
    int m_fd = -1;
};

std::string readHolderMetadata(int fd) {
    std::array<char, 4096> buf{};
    ssize_t n = 0;
    do {
        n = ::pread(fd, buf.data(), buf.size(), 0);
    } while (n < 0 && errno == EINTR);
    if (n <= 0) return {};
    return trimDiagnostic(std::string(buf.data(), static_cast<std::size_t>(n)));
}

// Writes the record over the old one and then cuts the file to its length, so
// a reader without the lock never finds the file empty during a rewrite.
bool writeLockMetadata(int fd, const std::string& text) noexcept {
    std::size_t written = 0;
    while (written < text.size()) {
        const ssize_t n = ::pwrite(fd, text.data() + written, text.size() - written, static_cast<off_t>(written));
        if (n < 0) {
            if (errno == EINTR) continue;
            return false;
        }
        if (n == 0) return false;
        written += static_cast<std::size_t>(n);
    }
    int rc = 0;
    do {
        rc = ::ftruncate(fd, static_cast<off_t>(text.size()));
    } while (rc != 0 && errno == EINTR);
    return rc == 0;
}

#else

// Non-copyable, non-movable RAII owner for one Win32 HANDLE during
// acquire(), readHolder(), and readActiveHolder(). Calling thread only.
class ScopedHandle {
public:
    explicit ScopedHandle(HANDLE handle = INVALID_HANDLE_VALUE) noexcept : m_handle(handle) {}
    ~ScopedHandle() {
        if (m_handle != INVALID_HANDLE_VALUE && m_handle != nullptr) {
            (void)::CloseHandle(m_handle);
        }
    }
    ScopedHandle(const ScopedHandle&) = delete;
    ScopedHandle& operator=(const ScopedHandle&) = delete;
    ScopedHandle(ScopedHandle&&) = delete;
    ScopedHandle& operator=(ScopedHandle&&) = delete;

    HANDLE get() const noexcept { return m_handle; }
    HANDLE release() noexcept { return std::exchange(m_handle, INVALID_HANDLE_VALUE); }

private:
    HANDLE m_handle = INVALID_HANDLE_VALUE;
};

bool isWindowsNonRegularPath(const std::filesystem::path& path) noexcept {
    const DWORD attrs = ::GetFileAttributesW(path.c_str());
    return attrs != INVALID_FILE_ATTRIBUTES &&
           (attrs & (FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_REPARSE_POINT)) != 0;
}

// Agreed 1-byte lock sentinel outside the metadata bytes [0, 4096) so a losing
// Windows process can still read holder metadata on ERROR_LOCK_VIOLATION.
// Must match WRITER_LOCK_WIN_OFFSET / WRITER_LOCK_WIN_LENGTH in packages/config/src/writer-lock.ts.
constexpr DWORD kWinLockOffset = 0x40000000UL;
constexpr DWORD kWinLockLength = 1UL;

std::string readHolderMetadata(HANDLE handle) noexcept {
    LARGE_INTEGER zero{};
    if (!::SetFilePointerEx(handle, zero, nullptr, FILE_BEGIN)) return {};
    std::string out(4096, '\0');
    DWORD got = 0;
    if (!::ReadFile(handle, out.data(), static_cast<DWORD>(out.size()), &got, nullptr) || got == 0) {
        return {};
    }
    out.resize(got);
    return out;
}

// Writes the record over the old one and then cuts the file to its length, so
// a reader without the lock never finds the file empty during a rewrite.
bool writeLockMetadata(HANDLE handle, const std::string& text) noexcept {
    LARGE_INTEGER zero{};
    if (!::SetFilePointerEx(handle, zero, nullptr, FILE_BEGIN)) return false;
    DWORD total = 0;
    while (total < static_cast<DWORD>(text.size())) {
        DWORD chunk = 0;
        if (!::WriteFile(handle, text.data() + total, static_cast<DWORD>(text.size()) - total, &chunk, nullptr) ||
            chunk == 0) {
            return false;
        }
        total += chunk;
    }
    // The file pointer is at the end of the record.
    return ::SetEndOfFile(handle) != 0;
}

#endif

} // namespace

// One attempt at the lock: the lock, or the raw record of its holder.
// Value type owned by the calling thread.
struct WriterLock::Attempt {
    WriterLock lock;
    bool busy = false;
    std::string holderRaw;
};

WriterLock::WriterLock(NativeHandle handle, std::filesystem::path path, std::int64_t acquiredAtMs) noexcept
    : m_handle(handle), m_path(std::move(path)), m_acquiredAtMs(acquiredAtMs) {}

WriterLock::~WriterLock() { release(); }

WriterLock::WriterLock(WriterLock&& other) noexcept
    : m_handle(std::exchange(other.m_handle, kInvalidHandle)), m_path(std::move(other.m_path)),
      m_acquiredAtMs(other.m_acquiredAtMs) {
    other.m_path.clear();
}

WriterLock& WriterLock::operator=(WriterLock&& other) noexcept {
    if (this != &other) {
        release();
        m_handle = std::exchange(other.m_handle, kInvalidHandle);
        m_path = std::move(other.m_path);
        m_acquiredAtMs = other.m_acquiredAtMs;
        other.m_path.clear();
    }
    return *this;
}

bool WriterLock::isLocked() const noexcept { return m_handle != kInvalidHandle; }

void WriterLock::release() noexcept {
    if (m_handle == kInvalidHandle) return;
    const NativeHandle handle = std::exchange(m_handle, kInvalidHandle);
    m_path.clear();
#ifdef _WIN32
    BY_HANDLE_FILE_INFORMATION info{};
    if (::GetFileInformationByHandle(handle, &info) &&
        (info.dwFileAttributes & (FILE_ATTRIBUTE_REPARSE_POINT | FILE_ATTRIBUTE_DIRECTORY)) == 0 &&
        ::GetFileType(handle) == FILE_TYPE_DISK) {
        LARGE_INTEGER zero{};
        if (::SetFilePointerEx(handle, zero, nullptr, FILE_BEGIN)) {
            (void)::SetEndOfFile(handle);
        }
    }
    OVERLAPPED overlapped{};
    overlapped.Offset = kWinLockOffset;
    (void)::UnlockFileEx(handle, 0, kWinLockLength, 0, &overlapped);
    (void)::CloseHandle(handle);
#else
    struct stat st{};
    if (::fstat(handle, &st) == 0 && S_ISREG(st.st_mode)) {
        int rc = 0;
        do {
            rc = ::ftruncate(handle, 0);
        } while (rc != 0 && errno == EINTR);
    }
    int rc = 0;
    do {
        rc = ::flock(handle, LOCK_UN);
    } while (rc != 0 && errno == EINTR);
    (void)::close(handle);
#endif
}

Result<WriterLock> WriterLock::acquire(const std::filesystem::path& dataDir, std::string instanceId,
                                       std::string appName) {
    auto attempt = tryAcquire(dataDir, LockRecord{std::move(instanceId), std::move(appName), {}, false});
    if (!attempt) return attempt.error();
    if (attempt.value().busy) {
        return Error{Errc::Busy, formatLockedErrorMessage(attempt.value().holderRaw), "writer_locked", false};
    }
    return std::move(attempt.value().lock);
}

Result<std::variant<WriterLock, LockHolder>> WriterLock::acquire(const std::filesystem::path& dataDir,
                                                                 const LockRecord& record) {
    auto attempt = tryAcquire(dataDir, record);
    if (!attempt) return attempt.error();
    if (!attempt.value().busy) {
        return std::variant<WriterLock, LockHolder>(std::move(attempt.value().lock));
    }
    LockHolder holder = parseHolder(attempt.value().holderRaw);
    if (holder.pid == 0) {
        const auto deadline = std::chrono::steady_clock::now() + kHolderReadWindow;
        while (std::chrono::steady_clock::now() < deadline) {
            std::this_thread::sleep_for(kHolderReadStep);
            auto again = readHolder(dataDir);
            if (!again) break;
            if (again.value().pid != 0) {
                return std::variant<WriterLock, LockHolder>(std::move(again).value());
            }
        }
    }
    return std::variant<WriterLock, LockHolder>(std::move(holder));
}

Result<LockHolder> WriterLock::readHolder(const std::filesystem::path& dataDir) {
    const std::filesystem::path lockPath = dataDir / kFileName;
#ifdef _WIN32
    // FILE_FLAG_BACKUP_SEMANTICS allows opening directory paths so their
    // FILE_ATTRIBUTE_DIRECTORY bit is inspected and classified as Errc::Invalid
    // rather than failing CreateFileW with ERROR_ACCESS_DENIED (ASTRA-R3-OTH-8).
    ScopedHandle handle(::CreateFileW(lockPath.c_str(), GENERIC_READ,
                                      FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, nullptr, OPEN_EXISTING,
                                      FILE_ATTRIBUTE_NORMAL | FILE_FLAG_OPEN_REPARSE_POINT |
                                          FILE_FLAG_BACKUP_SEMANTICS,
                                      nullptr));
    if (handle.get() == INVALID_HANDLE_VALUE || handle.get() == nullptr) {
        const DWORD err = ::GetLastError();
        if (err == ERROR_FILE_NOT_FOUND || err == ERROR_PATH_NOT_FOUND) {
            return Error{Errc::NotFound, "no writer.lock in the data folder", "writer_locked"};
        }
        if (isWindowsNonRegularPath(lockPath)) {
            return Error{Errc::Invalid, "writer.lock is not a regular file", "writer_locked"};
        }
        return Error{Errc::Internal,
                     "cannot open writer.lock: " + std::error_code(static_cast<int>(err), std::system_category()).message(),
                     "writer_locked"};
    }
    BY_HANDLE_FILE_INFORMATION info{};
    if (!::GetFileInformationByHandle(handle.get(), &info)) {
        const DWORD err = ::GetLastError();
        return Error{Errc::Internal,
                     "failed to inspect writer.lock: " +
                         std::error_code(static_cast<int>(err), std::system_category()).message(),
                     "writer_locked"};
    }
    if ((info.dwFileAttributes & (FILE_ATTRIBUTE_REPARSE_POINT | FILE_ATTRIBUTE_DIRECTORY)) != 0 ||
        ::GetFileType(handle.get()) != FILE_TYPE_DISK) {
        return Error{Errc::Invalid, "writer.lock is not a regular file", "writer_locked"};
    }
    return parseHolder(trimDiagnostic(readHolderMetadata(handle.get())));
#else
    ScopedFd fd(::open(lockPath.c_str(), O_RDONLY | O_CLOEXEC | O_NOFOLLOW | O_NONBLOCK));
    if (fd.get() < 0) {
        const int err = errno;
        if (err == ENOENT) return Error{Errc::NotFound, "no writer.lock in the data folder", "writer_locked"};
        if (err == ELOOP) return Error{Errc::Invalid, "refusing to open writer.lock symlink", "writer_locked"};
        if (err == EISDIR) return Error{Errc::Invalid, "writer.lock is not a regular file", "writer_locked"};
        return Error{Errc::Internal,
                     "cannot open writer.lock: " + std::error_code(err, std::generic_category()).message(),
                     "writer_locked"};
    }
    struct stat st{};
    if (::fstat(fd.get(), &st) != 0) {
        const int err = errno;
        return Error{Errc::Internal,
                     "failed to inspect writer.lock: " + std::error_code(err, std::generic_category()).message(),
                     "writer_locked"};
    }
    if (!S_ISREG(st.st_mode)) {
        return Error{Errc::Invalid, "writer.lock is not a regular file", "writer_locked"};
    }
    return parseHolder(readHolderMetadata(fd.get()));
#endif
}

Result<std::optional<LockHolder>> WriterLock::readActiveHolder(const std::filesystem::path& dataDir) {
    const std::filesystem::path lockPath = dataDir / kFileName;
#ifdef _WIN32
    ScopedHandle handle(::CreateFileW(lockPath.c_str(), GENERIC_READ,
                                      FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, nullptr, OPEN_EXISTING,
                                      FILE_ATTRIBUTE_NORMAL | FILE_FLAG_OPEN_REPARSE_POINT |
                                          FILE_FLAG_BACKUP_SEMANTICS,
                                      nullptr));
    if (handle.get() == INVALID_HANDLE_VALUE || handle.get() == nullptr) {
        const DWORD err = ::GetLastError();
        if (err == ERROR_FILE_NOT_FOUND || err == ERROR_PATH_NOT_FOUND) {
            return Error{Errc::NotFound, "no writer.lock in the data folder", "writer_locked"};
        }
        if (isWindowsNonRegularPath(lockPath)) {
            return Error{Errc::Invalid, "writer.lock is not a regular file", "writer_locked"};
        }
        return Error{Errc::Internal,
                     "cannot open writer.lock: " + std::error_code(static_cast<int>(err), std::system_category()).message(),
                     "writer_locked"};
    }
    BY_HANDLE_FILE_INFORMATION info{};
    if (!::GetFileInformationByHandle(handle.get(), &info)) {
        const DWORD err = ::GetLastError();
        return Error{Errc::Internal,
                     "failed to inspect writer.lock: " +
                         std::error_code(static_cast<int>(err), std::system_category()).message(),
                     "writer_locked"};
    }
    if ((info.dwFileAttributes & (FILE_ATTRIBUTE_REPARSE_POINT | FILE_ATTRIBUTE_DIRECTORY)) != 0 ||
        ::GetFileType(handle.get()) != FILE_TYPE_DISK) {
        return Error{Errc::Invalid, "writer.lock is not a regular file", "writer_locked"};
    }
    // Non-blocking shared probe: fails immediately with ERROR_LOCK_VIOLATION
    // whenever a holder holds the exclusive lock, without acquiring any lock.
    OVERLAPPED overlapped{};
    overlapped.Offset = kWinLockOffset;
    if (::LockFileEx(handle.get(), LOCKFILE_FAIL_IMMEDIATELY, 0, kWinLockLength, 0, &overlapped)) {
        (void)::UnlockFileEx(handle.get(), 0, kWinLockLength, 0, &overlapped);
        return std::optional<LockHolder>{std::nullopt};
    }
    const DWORD lockErr = ::GetLastError();
    if (lockErr != ERROR_LOCK_VIOLATION) {
        return Error{Errc::Internal,
                     "failed to probe writer.lock: " +
                         std::error_code(static_cast<int>(lockErr), std::system_category()).message(),
                     "writer_locked"};
    }
    return std::optional<LockHolder>{parseHolder(trimDiagnostic(readHolderMetadata(handle.get())))};
#else
    ScopedFd fd(::open(lockPath.c_str(), O_RDONLY | O_CLOEXEC | O_NOFOLLOW | O_NONBLOCK));
    if (fd.get() < 0) {
        const int err = errno;
        if (err == ENOENT) return Error{Errc::NotFound, "no writer.lock in the data folder", "writer_locked"};
        if (err == ELOOP) return Error{Errc::Invalid, "refusing to open writer.lock symlink", "writer_locked"};
        if (err == EISDIR) return Error{Errc::Invalid, "writer.lock is not a regular file", "writer_locked"};
        return Error{Errc::Internal,
                     "cannot open writer.lock: " + std::error_code(err, std::generic_category()).message(),
                     "writer_locked"};
    }
    struct stat st{};
    if (::fstat(fd.get(), &st) != 0) {
        const int err = errno;
        return Error{Errc::Internal,
                     "failed to inspect writer.lock: " + std::error_code(err, std::generic_category()).message(),
                     "writer_locked"};
    }
    if (!S_ISREG(st.st_mode)) {
        return Error{Errc::Invalid, "writer.lock is not a regular file", "writer_locked"};
    }
    // Non-blocking shared probe on a fresh open file description: fails
    // immediately with EWOULDBLOCK whenever a live holder keeps LOCK_EX.
    int rc = 0;
    do {
        rc = ::flock(fd.get(), LOCK_SH | LOCK_NB);
    } while (rc != 0 && errno == EINTR);
    if (rc == 0) {
        do {
            rc = ::flock(fd.get(), LOCK_UN);
        } while (rc != 0 && errno == EINTR);
        return std::optional<LockHolder>{std::nullopt};
    }
    const int lockErr = errno;
    if (lockErr != EWOULDBLOCK && lockErr != EAGAIN) {
        return Error{Errc::Internal,
                     "failed to probe writer.lock: " + std::error_code(lockErr, std::generic_category()).message(),
                     "writer_locked"};
    }
    return std::optional<LockHolder>{parseHolder(readHolderMetadata(fd.get()))};
#endif
}

Result<void> WriterLock::rewriteRecord(const LockRecord& record) {
    if (!isLocked()) return Error{Errc::Invalid, "writer.lock is not held", "writer_locked"};
    if (!writeLockMetadata(m_handle, buildLockMetadata(record, m_acquiredAtMs))) {
        return Error{Errc::Internal, "cannot write the holder record of writer.lock", "writer_locked"};
    }
    return {};
}

Result<WriterLock::Attempt> WriterLock::tryAcquire(const std::filesystem::path& dataDir, const LockRecord& record) {
    if (dataDir.empty()) {
        return Error{Errc::Invalid, "writer.lock requires a non-empty data folder", "writer_locked"};
    }
    std::error_code fsError;
    std::filesystem::create_directories(dataDir, fsError);
    if (fsError) {
        return Error{Errc::Internal, "cannot prepare data folder for writer.lock: " + fsError.message(),
                     "writer_locked"};
    }
    std::filesystem::path lockPath = dataDir / kFileName;
#ifdef _WIN32
    ScopedHandle handle(::CreateFileW(lockPath.c_str(), GENERIC_READ | GENERIC_WRITE,
                                      FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, nullptr, OPEN_ALWAYS,
                                      FILE_ATTRIBUTE_NORMAL | FILE_FLAG_OPEN_REPARSE_POINT, nullptr));
    if (handle.get() == INVALID_HANDLE_VALUE || handle.get() == nullptr) {
        const DWORD err = ::GetLastError();
        if (isWindowsNonRegularPath(lockPath)) {
            return Error{Errc::Invalid, "refusing to open writer.lock symlink, reparse point, or non-regular file",
                         "writer_locked"};
        }
        return Error{Errc::Internal,
                     "cannot open writer.lock: " + std::error_code(static_cast<int>(err), std::system_category()).message(),
                     "writer_locked"};
    }
    BY_HANDLE_FILE_INFORMATION info{};
    if (!::GetFileInformationByHandle(handle.get(), &info)) {
        const DWORD err = ::GetLastError();
        return Error{Errc::Internal,
                     "failed to inspect writer.lock: " +
                         std::error_code(static_cast<int>(err), std::system_category()).message(),
                     "writer_locked"};
    }
    if ((info.dwFileAttributes & (FILE_ATTRIBUTE_REPARSE_POINT | FILE_ATTRIBUTE_DIRECTORY)) != 0 ||
        ::GetFileType(handle.get()) != FILE_TYPE_DISK) {
        return Error{Errc::Invalid, "refusing to open writer.lock symlink, reparse point, or non-regular file",
                     "writer_locked"};
    }
    OVERLAPPED overlapped{};
    overlapped.Offset = kWinLockOffset;
    if (!::LockFileEx(handle.get(), LOCKFILE_EXCLUSIVE_LOCK | LOCKFILE_FAIL_IMMEDIATELY, 0, kWinLockLength, 0,
                      &overlapped)) {
        const DWORD err = ::GetLastError();
        if (err == ERROR_LOCK_VIOLATION) {
            return Attempt{WriterLock(), true, trimDiagnostic(readHolderMetadata(handle.get()))};
        }
        return Error{Errc::Internal,
                     "failed to lock writer.lock: " +
                         std::error_code(static_cast<int>(err), std::system_category()).message(),
                     "writer_locked"};
    }
    const std::int64_t acquiredAtMs = nowMs();
    WriterLock acquired(handle.release(), std::move(lockPath), acquiredAtMs);
    if (!writeLockMetadata(acquired.m_handle, buildLockMetadata(record, acquiredAtMs))) {
        return Error{Errc::Internal, "cannot write the holder record of writer.lock", "writer_locked"};
    }
    return Attempt{std::move(acquired), false, {}};
#else
    ScopedFd fd(::open(lockPath.c_str(), O_RDWR | O_CREAT | O_CLOEXEC | O_NOFOLLOW | O_NONBLOCK, 0600));
    if (fd.get() < 0) {
        const int err = errno;
        if (err == ELOOP) {
            return Error{Errc::Invalid, "refusing to open writer.lock symlink", "writer_locked"};
        }
        if (err == EISDIR) {
            return Error{Errc::Invalid, "writer.lock is not a regular file", "writer_locked"};
        }
        return Error{Errc::Internal,
                     "cannot open writer.lock: " + std::error_code(err, std::generic_category()).message(),
                     "writer_locked"};
    }
    struct stat st{};
    if (::fstat(fd.get(), &st) != 0) {
        const int err = errno;
        return Error{Errc::Internal,
                     "failed to inspect writer.lock: " + std::error_code(err, std::generic_category()).message(),
                     "writer_locked"};
    }
    if (!S_ISREG(st.st_mode)) {
        return Error{Errc::Invalid, "writer.lock is not a regular file", "writer_locked"};
    }
    int rc = 0;
    do {
        rc = ::flock(fd.get(), LOCK_EX | LOCK_NB);
    } while (rc != 0 && errno == EINTR);
    if (rc != 0) {
        const int err = errno;
        if (err == EWOULDBLOCK || err == EAGAIN) {
            return Attempt{WriterLock(), true, readHolderMetadata(fd.get())};
        }
        return Error{Errc::Internal,
                     "failed to lock writer.lock: " + std::error_code(err, std::generic_category()).message(),
                     "writer_locked"};
    }
    const std::int64_t acquiredAtMs = nowMs();
    WriterLock acquired(fd.release(), std::move(lockPath), acquiredAtMs);
    if (!writeLockMetadata(acquired.m_handle, buildLockMetadata(record, acquiredAtMs))) {
        return Error{Errc::Internal, "cannot write the holder record of writer.lock", "writer_locked"};
    }
    return Attempt{std::move(acquired), false, {}};
#endif
}

} // namespace nodetool::datastore
