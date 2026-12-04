#pragma once

#include <nodetool/core/result.h>

#include <filesystem>
#include <string>

namespace nodetool::datastore {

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
    WriterLock(NativeHandle handle, std::filesystem::path path) noexcept;

    NativeHandle m_handle = kInvalidHandle;
    std::filesystem::path m_path;
};

} // namespace nodetool::datastore
