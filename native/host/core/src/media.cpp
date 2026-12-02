#include "nodetool/host/media.h"

#include <algorithm>
#include <cerrno>
#include <exception>
#include <semaphore>
#include <optional>
#include <thread>
#include <system_error>

#ifdef _WIN32
#define NOMINMAX
#include <windows.h>
#else
#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>
#endif

namespace nodetool::host {
namespace {
thread_local ThreadRole role = ThreadRole::Worker;

Error fileError(std::error_code ec) {
    auto code = Errc::Internal;
    if (ec == std::errc::no_such_file_or_directory) code = Errc::NotFound;
    if (ec == std::errc::permission_denied) code = Errc::NotGranted;
    return {code, ec.message(), {}};
}

Error cancelled() { return {Errc::Cancelled, "read cancelled", {}}; }
} // namespace

void setThreadRole(ThreadRole value) noexcept { role = value; }
ScopedThreadRole::ScopedThreadRole(ThreadRole value) noexcept : m_previous(role) { setThreadRole(value); }

// Immutable after open. All readers use explicit offsets on this handle.
struct OpenFile {
    OpenFile() = default;
    OpenFile(const OpenFile&) = delete;
    OpenFile& operator=(const OpenFile&) = delete;
#ifdef _WIN32
    HANDLE fd = INVALID_HANDLE_VALUE;
    ~OpenFile() { if (fd != INVALID_HANDLE_VALUE) CloseHandle(fd); }
#else
    int fd = -1;
    ~OpenFile() { if (fd >= 0) ::close(fd); }
#endif
    std::uint64_t size = 0;
    std::string key;
    std::u8string hint;
};

namespace {
Result<std::shared_ptr<const OpenFile>> openFile(const std::filesystem::path& path, std::stop_token stop) {
    if (stop.stop_requested()) return cancelled();
    auto file = std::make_shared<OpenFile>();
#ifdef _WIN32
    file->fd = CreateFileW(path.c_str(), GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                           nullptr, OPEN_EXISTING, FILE_FLAG_OVERLAPPED | FILE_FLAG_BACKUP_SEMANTICS, nullptr);
    if (file->fd == INVALID_HANDLE_VALUE) return fileError({static_cast<int>(GetLastError()), std::system_category()});
    BY_HANDLE_FILE_INFORMATION info{};
    if (!GetFileInformationByHandle(file->fd, &info)) {
        return fileError({static_cast<int>(GetLastError()), std::system_category()});
    }
    if (GetFileType(file->fd) != FILE_TYPE_DISK || (info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY)) {
        return Error{Errc::Invalid, "media source must be a regular file", {}};
    }
    auto wide = [](DWORD high, DWORD low) { return (std::uint64_t(high) << 32) | low; };
    file->size = wide(info.nFileSizeHigh, info.nFileSizeLow);
    FILE_BASIC_INFO basic{};
    if (!GetFileInformationByHandleEx(file->fd, FileBasicInfo, &basic, sizeof(basic))) {
        return fileError({static_cast<int>(GetLastError()), std::system_category()});
    }
    FILE_ID_INFO id{};
    if (GetFileInformationByHandleEx(file->fd, FileIdInfo, &id, sizeof(id))) {
        // ReFS uses all 128 bits of the file ID.
        constexpr std::string_view hex = "0123456789abcdef";
        file->key = "local:" + std::to_string(id.VolumeSerialNumber) + ":";
        for (auto byte : id.FileId.Identifier) {
            file->key += hex[byte >> 4];
            file->key += hex[byte & 15];
        }
    } else {
        file->key = "local64:" + std::to_string(info.dwVolumeSerialNumber) + ":" +
            std::to_string(wide(info.nFileIndexHigh, info.nFileIndexLow));
    }
    file->key += ":" + std::to_string(basic.ChangeTime.QuadPart);
    file->key += ":" + std::to_string(wide(info.ftLastWriteTime.dwHighDateTime, info.ftLastWriteTime.dwLowDateTime));
#else
    static_assert(sizeof(off_t) >= 8);
    do {
        if (stop.stop_requested()) return cancelled();
        file->fd = ::open(path.c_str(), O_RDONLY | O_CLOEXEC | O_NONBLOCK);
    } while (file->fd < 0 && errno == EINTR);
    if (file->fd < 0) return fileError({errno, std::generic_category()});
    struct stat info{};
    if (stop.stop_requested()) return cancelled();
    if (::fstat(file->fd, &info) != 0) return fileError({errno, std::generic_category()});
    if (!S_ISREG(info.st_mode)) return Error{Errc::Invalid, "media source must be a regular file", {}};
#ifdef __APPLE__
    const auto modified = info.st_mtimespec;
    const auto changed = info.st_ctimespec;
#else
    const auto modified = info.st_mtim;
    const auto changed = info.st_ctim;
#endif
    if (info.st_size < 0) return Error{Errc::Corrupt, "negative file size", {}};
    file->size = static_cast<std::uint64_t>(info.st_size);
    file->key = "local:" + std::to_string(info.st_dev) + ":" + std::to_string(info.st_ino) + ":" +
        std::to_string(modified.tv_sec) + ":" + std::to_string(modified.tv_nsec) + ":" +
        std::to_string(changed.tv_sec) + ":" + std::to_string(changed.tv_nsec);
#endif
    file->key += ":" + std::to_string(file->size);
    if (stop.stop_requested()) return cancelled();
    file->hint = path.filename().u8string();
    return std::shared_ptr<const OpenFile>(std::move(file));
}

// The opener owns its path and result until a slow kernel open returns.
struct PendingOpen {
    // The worker and the stop callback can each signal once.
    std::counting_semaphore<2> ready{0};
    std::optional<Result<std::shared_ptr<const OpenFile>>> result;
    std::exception_ptr exception;
};
} // namespace

Result<MediaLease> MediaLease::openLocal(const std::filesystem::path& path, std::stop_token stop) {
    if (role != ThreadRole::Worker) return Error{Errc::WrongThread, "media open requires a worker thread", {}};
    if (stop.stop_requested()) return cancelled();
    if (!stop.stop_possible()) {
        auto result = openFile(path, stop);
        if (!result) return result.error();
        return MediaLease(std::move(result).value());
    }
    auto pending = std::make_shared<PendingOpen>();
    std::thread opener([pending, path = std::filesystem::path(path), stop] {
        try {
            auto result = openFile(path, stop);
            pending->result.emplace(std::move(result));
        } catch (...) {
            pending->exception = std::current_exception();
        }
        pending->ready.release();
    });
    std::stop_callback wake(stop, [&pending]() noexcept { pending->ready.release(); });
    pending->ready.acquire();
    if (stop.stop_requested()) {
        opener.detach();
        return cancelled();
    }
    opener.join();
    if (stop.stop_requested()) return cancelled();
    if (!pending->result) std::rethrow_exception(pending->exception);
    auto& result = *pending->result;
    if (!result) return result.error();
    return MediaLease(std::move(result).value());
}

namespace {
#ifdef _WIN32
struct CloseEvent {
    void operator()(void* event) const noexcept { CloseHandle(event); }
};
#endif

// Single reading thread. The stop token may be signalled by any thread.
class LocalReader final : public ByteReader {
public:
    explicit LocalReader(std::shared_ptr<const OpenFile> file) : m_file(std::move(file)) {}
    std::uint64_t size() const noexcept override { return m_file->size; }
    Result<std::size_t> read(std::uint64_t offset, std::span<std::byte> into, std::stop_token stop) override {
        if (role != ThreadRole::Worker) return Error{Errc::WrongThread, "media read requires a worker thread", {}};
        if (stop.stop_requested()) return cancelled();
        if (offset >= size() || into.empty()) return std::size_t{0};
        into = into.first(static_cast<std::size_t>(std::min<std::uint64_t>({into.size(), size() - offset, INT32_MAX})));
#ifdef _WIN32
        if (!m_event) return fileError({static_cast<int>(m_eventError), std::system_category()});
        if (!ResetEvent(m_event.get())) return fileError({static_cast<int>(GetLastError()), std::system_category()});
        OVERLAPPED op{};
        op.Offset = static_cast<DWORD>(offset);
        op.OffsetHigh = static_cast<DWORD>(offset >> 32);
        op.hEvent = m_event.get();
        DWORD count = 0;
        const bool pending = !ReadFile(m_file->fd, into.data(), static_cast<DWORD>(into.size()), nullptr, &op);
        if (pending) {
            const DWORD err = GetLastError();
            if (err == ERROR_HANDLE_EOF) return Error{Errc::Conflict, "media file shrank", {}};
            if (err != ERROR_IO_PENDING) return fileError({static_cast<int>(err), std::system_category()});
        }
        // Installation also cancels a stop that raced submission. Always drain the operation.
        std::stop_callback cancel(stop, [&]() noexcept { CancelIoEx(m_file->fd, &op); });
        if (!GetOverlappedResult(m_file->fd, &op, &count, pending ? TRUE : FALSE)) {
            const DWORD err = GetLastError();
            if (err == ERROR_OPERATION_ABORTED) return cancelled();
            if (err == ERROR_HANDLE_EOF) return Error{Errc::Conflict, "media file shrank", {}};
            return fileError({static_cast<int>(err), std::system_category()});
        }
#else
        ssize_t count;
        do {
            if (stop.stop_requested()) return cancelled();
            count = ::pread(m_file->fd, into.data(), into.size(), static_cast<off_t>(offset));
        } while (count < 0 && errno == EINTR);
        if (count < 0) return fileError({errno, std::generic_category()});
#endif
        if (!count) return Error{Errc::Conflict, "media file shrank", {}};
        return static_cast<std::size_t>(count);
    }

private:
    // The lease and concurrent readers can be destroyed in any order.
    std::shared_ptr<const OpenFile> m_file;
#ifdef _WIN32
    std::unique_ptr<void, CloseEvent> m_event{CreateEventW(nullptr, TRUE, FALSE, nullptr)};
    DWORD m_eventError = m_event ? ERROR_SUCCESS : GetLastError();
#endif
};
} // namespace

std::uint64_t MediaLease::size() const noexcept { return m_file ? m_file->size : 0; }
std::string_view MediaLease::cacheKey() const noexcept { return m_file ? std::string_view(m_file->key) : std::string_view{}; }
std::string MediaLease::filenameHint() const {
    return m_file ? std::string(m_file->hint.begin(), m_file->hint.end()) : std::string{};
}
std::unique_ptr<ByteReader> MediaLease::openReader() const { return m_file ? std::make_unique<LocalReader>(m_file) : nullptr; }

} // namespace nodetool::host
