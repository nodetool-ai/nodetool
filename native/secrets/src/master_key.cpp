#include "nodetool/secrets/master_key.h"

#include "nodetool/secrets/crypto.h"

#include <mutex>
#include <optional>
#include <system_error>
#include <utility>

#if defined(_WIN32)
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#else
#include <cerrno>
#include <fcntl.h>
#include <sys/file.h>
#include <unistd.h>
#endif

namespace nodetool::secrets {
namespace {

Error unavailable(std::string message) {
    return Error{Errc::Offline, std::move(message), std::string(kMasterKeyUnavailable)};
}

// Thread-safe: m_mutex guards m_key.
class MemoryStore final : public MasterKeyStore {
public:
    MasterKeyRead read() override {
        const std::lock_guard lock(m_mutex);
        if (!m_key) return {MasterKeyRead::Status::Absent, {}, {}};
        return {MasterKeyRead::Status::Found, *m_key, {}};
    }
    Result<void> write(std::string_view key) override {
        const std::lock_guard lock(m_mutex);
        if (!m_key) m_key = std::string(key);
        return {};
    }

private:
    std::mutex m_mutex;
    std::optional<std::string> m_key;  // guarded by m_mutex
};

// An exclusive lock on one file, held until destruction. One thread.
class FileLock {
public:
    static Result<FileLock> acquire(const std::filesystem::path& path) {
        std::error_code ec;
        std::filesystem::create_directories(path.parent_path(), ec);
#if defined(_WIN32)
        const HANDLE handle = CreateFileW(path.c_str(), GENERIC_READ | GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE, nullptr,
                                          OPEN_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr);
        if (handle == INVALID_HANDLE_VALUE) return unavailable("cannot open " + path.string());
        OVERLAPPED range{};
        if (!LockFileEx(handle, LOCKFILE_EXCLUSIVE_LOCK, 0, 1, 0, &range)) {
            (void)CloseHandle(handle);
            return unavailable("cannot lock " + path.string());
        }
        return FileLock(handle);
#else
        const int fd = ::open(path.c_str(), O_RDWR | O_CREAT | O_CLOEXEC, 0600);
        if (fd < 0) return unavailable("cannot open " + path.string());
        while (::flock(fd, LOCK_EX) != 0) {
            if (errno == EINTR) continue;
            (void)::close(fd);
            return unavailable("cannot lock " + path.string());
        }
        return FileLock(fd);
#endif
    }
    FileLock(FileLock&& other) noexcept : m_handle(std::exchange(other.m_handle, kNone)) {}
    FileLock& operator=(FileLock&&) = delete;
    FileLock(const FileLock&) = delete;
    FileLock& operator=(const FileLock&) = delete;
    ~FileLock() {
        if (m_handle == kNone) return;
#if defined(_WIN32)
        OVERLAPPED range{};
        (void)UnlockFileEx(m_handle, 0, 1, 0, &range);
        (void)CloseHandle(m_handle);
#else
        (void)::flock(m_handle, LOCK_UN);
        (void)::close(m_handle);
#endif
    }

private:
#if defined(_WIN32)
    using Handle = HANDLE;
    static inline const Handle kNone = INVALID_HANDLE_VALUE;
#else
    using Handle = int;
    static constexpr Handle kNone = -1;
#endif
    explicit FileLock(Handle handle) : m_handle(handle) {}
    Handle m_handle = kNone;
};

} // namespace

std::unique_ptr<MasterKeyStore> memoryMasterKeyStore() { return std::make_unique<MemoryStore>(); }

Result<std::string> loadMasterKey(const MasterKeyOptions& options) {
    if (!options.envKey.empty()) return options.envKey;
    if (options.store == nullptr) return unavailable("this computer has no credential store for the master key");

    std::optional<FileLock> lock;
    if (!options.lockFile.empty()) {
        auto acquired = FileLock::acquire(options.lockFile);
        if (!acquired) return acquired.error();
        lock.emplace(std::move(acquired).value());
    }

    MasterKeyRead stored = options.store->read();
    if (stored.status == MasterKeyRead::Status::Found && !stored.key.empty()) return std::move(stored.key);
    if (stored.status == MasterKeyRead::Status::Unavailable) {
        // No answer is not "no key": a second key would make the rows of the first unreadable (Q7).
        return unavailable("the master key store gave no answer: " + stored.message);
    }

    // First use. A key that is not stored would make every row unreadable after a restart.
    const auto created = generateMasterKey();
    if (!created) return unavailable("the system has no random source for a master key");
    if (auto written = options.store->write(*created); !written) {
        return unavailable("the master key store refused the new key: " + written.error().message);
    }
    stored = options.store->read();
    if (stored.status != MasterKeyRead::Status::Found || stored.key.empty()) {
        return unavailable("the master key store did not return the new key: " + stored.message);
    }
    return std::move(stored.key);
}

} // namespace nodetool::secrets
