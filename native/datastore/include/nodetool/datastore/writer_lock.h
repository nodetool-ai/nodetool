#pragma once

#include <nodetool/core/result.h>

#include <chrono>
#include <cstdint>
#include <filesystem>
#include <optional>
#include <string>
#include <variant>

namespace nodetool::datastore {

// What a holder writes into `writer.lock` beside its pid and its acquire time
// (docs/plans/native-apps/daemon.md, D2). Empty text fields and a false
// `draining` are left out of the file.
struct LockRecord {
    std::string instanceId;
    std::string appName;
    // File name of the database the holder serves, such as "nodetool.sqlite3".
    std::string database;
    // The holder runs its exit and still holds the lock.
    bool draining = false;
};

// The holder record a contender read from a held `writer.lock`. A field the
// file does not carry keeps its default, and `pid` 0 means the file had no
// readable record.
struct LockHolder {
    std::int64_t pid = 0;
    std::string instanceId;
    std::string appName;
    std::string database;
    bool draining = false;
};

// Move-only RAII exclusive advisory OS file lock on `<dataDir>/writer.lock`.
// POSIX: flock(LOCK_EX | LOCK_NB) on an O_CLOEXEC | O_NOFOLLOW descriptor.
// Windows: LockFileEx(LOCKFILE_EXCLUSIVE_LOCK | LOCKFILE_FAIL_IMMEDIATELY)
// with FILE_FLAG_OPEN_REPARSE_POINT.
//
// Thread affinity: one owning thread at a time. Callers handing a WriterLock
// between threads (for example, to a WriteLane thread) must synchronize the
// transfer externally.
class [[nodiscard]] WriterLock {
public:
    static constexpr const char* kFileName = "writer.lock";
    // How long a reader retries an empty/torn holder record while the lock is
    // actively held (the holder writes its metadata right after locking or
    // during rewriteRecord()).
    static constexpr std::chrono::milliseconds kHolderReadWindow{250};
    static constexpr std::chrono::milliseconds kHolderReadStep{10};

    WriterLock() noexcept = default;
    ~WriterLock();
    WriterLock(const WriterLock&) = delete;
    WriterLock& operator=(const WriterLock&) = delete;
    WriterLock(WriterLock&& other) noexcept;
    WriterLock& operator=(WriterLock&& other) noexcept;

    // Creates/opens `<dataDir>/writer.lock` and acquires a non-blocking exclusive
    // advisory lock. Writes process PID, optional instanceId, and optional appName
    // metadata for diagnostics. Returns Errc::Busy (subject "writer_locked",
    // retryable = false) if another app or process already holds the lock.
    static Result<WriterLock> acquire(const std::filesystem::path& dataDir, std::string instanceId = {},
                                      std::string appName = {});

    // Same lock, with the full holder record. When another process holds the
    // lock, the value is that holder's record and no error: the caller decides
    // from it. A holder writes its record after it takes the lock, so an empty
    // record is read again for up to 250 ms.
    static Result<std::variant<WriterLock, LockHolder>> acquire(const std::filesystem::path& dataDir,
                                                                const LockRecord& record);

    // Reads the holder record of `<dataDir>/writer.lock` without the lock.
    // NotFound when the file is missing; Invalid when it is a symlink, FIFO, or
    // other non-regular file. A file with no readable record gives a holder
    // with `pid` 0. The record of a crashed holder stays in the file, so this
    // does not prove that the lock is held.
    static Result<LockHolder> readHolder(const std::filesystem::path& dataDir);

    // Inspects `<dataDir>/writer.lock` without blocking, verifying it is a
    // regular file and probing whether another open file description currently
    // holds its exclusive advisory lock. Returns `std::nullopt` when no process
    // holds the exclusive lock, or the parsed `LockHolder` when it is held
    // (`pid == 0` if the holder is still writing its metadata).
    static Result<std::optional<LockHolder>> readActiveHolder(const std::filesystem::path& dataDir);

    // Rewrites the record of the held lock in place, with the pid and the
    // acquire time it already has. Errc::Invalid when the lock is not held.
    // Runs on the thread that owns the lock object.
    Result<void> rewriteRecord(const LockRecord& record);

    // Releases the advisory lock and closes the OS descriptor. Idempotent.
    // Leaves the lock file inode in place (never unlinks) so concurrent contenders
    // synchronize on the same inode.
    void release() noexcept;

    bool isLocked() const noexcept;
    explicit operator bool() const noexcept { return isLocked(); }
    const std::filesystem::path& path() const noexcept { return m_path; }

private:
#ifdef _WIN32
    using NativeHandle = void*;
    static constexpr NativeHandle kInvalidHandle = nullptr;
#else
    using NativeHandle = int;
    static constexpr NativeHandle kInvalidHandle = -1;
#endif
    WriterLock(NativeHandle handle, std::filesystem::path path, std::int64_t acquiredAtMs) noexcept;
    struct Attempt;
    static Result<Attempt> tryAcquire(const std::filesystem::path& dataDir, const LockRecord& record);

    NativeHandle m_handle = kInvalidHandle;
    std::filesystem::path m_path;
    std::int64_t m_acquiredAtMs = 0;
};

} // namespace nodetool::datastore
