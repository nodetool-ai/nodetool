#include <nodetool/media/media.h>
#include <nodetool/core/detail/thread_role.h>

#include <algorithm>
#include <array>
#include <cassert>
#include <cerrno>
#include <climits>
#include <system_error>

#ifdef _WIN32
#define NOMINMAX
#include <windows.h>
#else
#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>
#endif

namespace nodetool {
namespace {
namespace fs = std::filesystem;

Error fileError(std::error_code ec) {
    auto code = Errc::Internal;
    if (ec == std::errc::no_such_file_or_directory) code = Errc::NotFound;
    if (ec == std::errc::permission_denied) code = Errc::NotGranted;
    return {code, ec.message(), {}};
}

Error readCancelled() { return {Errc::Cancelled, "read cancelled", {}}; }
} // namespace

// Immutable after open. All readers use explicit offsets on this handle.
struct OpenFile final : detail::LeaseSource, std::enable_shared_from_this<OpenFile> {
    OpenFile() = default;
    OpenFile(const OpenFile&) = delete;
    OpenFile& operator=(const OpenFile&) = delete;
#ifdef _WIN32
    HANDLE fd = INVALID_HANDLE_VALUE;
    ~OpenFile() override { if (fd != INVALID_HANDLE_VALUE) CloseHandle(fd); }
#else
    int fd = -1;
    ~OpenFile() override { if (fd >= 0) ::close(fd); }
#endif
    std::uint64_t length = 0;
    std::string key;
    std::uint64_t size() const noexcept override { return length; }
    std::string_view cacheKey() const noexcept override { return key; }
    MediaVariant variant() const noexcept override { return MediaVariant::Original; }
    std::string_view contentType() const noexcept override { return {}; }
    bool complete() const noexcept override { return true; }
    std::unique_ptr<ByteReader> openReader() const override;
    Op<void> whenComplete() const override {
        Completion<void> completion;
        completion.complete({});
        return completion.operation();
    }
};

bool detail::pathInsideRoot(const fs::path& path, const fs::path& root) {
    auto a = path.begin();
    auto b = root.begin();
    while (a != path.end() && b != root.end() && *a == *b) {
        ++a;
        ++b;
    }
    return b == root.end();
}

bool detail::isWorkspaceRef(const MediaRef& ref) noexcept {
    return ref.kind == MediaRef::Kind::File && std::string_view(ref.id).starts_with(kWorkspaceScheme);
}

namespace {
bool lowerHex(std::string_view value, std::size_t size) {
    return value.size() == size && std::all_of(value.begin(), value.end(), [](char c) {
        return (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f');
    });
}
} // namespace

// workspace://<workspace id>/games/<game id>/assets/<sha256>[.ext]. Both ids
// have the resource id shape (32 lowercase hex), so no segment is "." or ".."
// and the ref names only a game asset, never another workspace file.
Result<detail::WorkspaceFile> detail::parseWorkspaceRef(const MediaRef& ref) {
    if (!isWorkspaceRef(ref)) return Error{Errc::Invalid, "not a workspace ref", ref.id};
    const std::string_view rest = std::string_view(ref.id).substr(kWorkspaceScheme.size());
    const auto slash = rest.find('/');
    if (slash == std::string_view::npos || slash == 0 || slash + 1 >= rest.size()) {
        return Error{Errc::Invalid, "workspace ref needs a workspace id and a path", ref.id};
    }
    WorkspaceFile file{std::string(rest.substr(0, slash)), std::string(rest.substr(slash + 1)), {}};
    if (!lowerHex(file.workspaceId, 32)) return Error{Errc::Invalid, "workspace ref has an invalid workspace id", ref.id};
    std::vector<std::string_view> segments;
    for (std::string_view path = file.path; !path.empty();) {
        const auto end = path.find('/');
        segments.push_back(path.substr(0, end));
        if (end == std::string_view::npos) break;
        path = path.substr(end + 1);
        if (path.empty()) segments.emplace_back();
    }
    if (segments.size() != 4 || segments[0] != "games" || !lowerHex(segments[1], 32) || segments[2] != "assets") {
        return Error{Errc::Invalid, "workspace ref is not a game asset path", ref.id};
    }
    const auto name = segments[3];
    const auto stem = name.substr(0, name.find('.'));
    if (!lowerHex(stem, 64) || name.find('/') != std::string_view::npos || name.find('\\') != std::string_view::npos ||
        name.find("..") != std::string_view::npos) {
        return Error{Errc::Invalid, "workspace ref does not end in a SHA-256 digest", ref.id};
    }
    file.digest = std::string(stem);
    return file;
}

std::optional<Error> detail::checkMediaGrant(const MediaGrants& grants, const MediaRef& ref, bool canonicalizeFile) {
    if (isWorkspaceRef(ref)) {
        if (grants.projectId.empty()) return Error{Errc::NotGranted, "media grant denied", "projectId"};
        return {};
    }
    if (ref.kind == MediaRef::Kind::Asset && !grants.readAssetMedia) {
        return Error{Errc::NotGranted, "media grant denied", "readAssetMedia"};
    }
    if (ref.kind == MediaRef::Kind::Package && !grants.readPackageMedia) {
        return Error{Errc::NotGranted, "media grant denied", "readPackageMedia"};
    }
    if (ref.kind == MediaRef::Kind::File) {
        // Empty grants never consult the filesystem.
        if (grants.mediaRoots.empty()) {
            return Error{Errc::NotGranted, "media root denied", "mediaRoots"};
        }
        if (canonicalizeFile) {
            // A missing file under a granted root resolves through its existing parents,
            // so the lookup reports NotFound instead of a denial.
            std::error_code error;
            const auto path = fs::weakly_canonical(ref.id, error);
            if (!error) {
                for (const auto& root : grants.mediaRoots) {
                    std::error_code rootError;
                    const auto canonical = fs::canonical(root, rootError);
                    if (!rootError && pathInsideRoot(path, canonical)) return {};
                }
            }
        } else {
            const auto path = fs::path(ref.id).lexically_normal();
            if (path.is_absolute()) {
                for (const auto& root : grants.mediaRoots) {
                    const auto normalized = root.lexically_normal();
                    if (!normalized.is_absolute()) continue;
                    if (pathInsideRoot(path, normalized)) return {};
                }
            }
        }
        return Error{Errc::NotGranted, "media root denied", "mediaRoots"};
    }
    return {};
}

Result<MediaLease> MediaLease::openLocal(const fs::path& path, std::stop_token stop) {
    assert(detail::threadRole() == ThreadRole::Worker);
    if (detail::threadRole() != ThreadRole::Worker) {
        return Error{Errc::WrongThread, "media open requires a worker thread", {}};
    }
    auto opened = detail::openFile(path, stop);
    if (!opened) return opened.error();
    return MediaLease(std::move(opened).value().source);
}

Result<detail::OpenedFile> detail::openFile(const fs::path& path, std::stop_token stop) {
    if (stop.stop_requested()) return readCancelled();
    // Leases and readers retain the descriptor independently of the caller.
    auto file = std::make_shared<OpenFile>();
    detail::OpenedFile opened;
#ifdef _WIN32
    file->fd = CreateFileW(path.c_str(), GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                           nullptr, OPEN_EXISTING, FILE_FLAG_OVERLAPPED | FILE_FLAG_BACKUP_SEMANTICS, nullptr);
    if (file->fd == INVALID_HANDLE_VALUE) return fileError({static_cast<int>(GetLastError()), std::system_category()});
    if (stop.stop_requested()) return readCancelled();
    BY_HANDLE_FILE_INFORMATION info{};
    if (!GetFileInformationByHandle(file->fd, &info)) {
        return fileError({static_cast<int>(GetLastError()), std::system_category()});
    }
    if (stop.stop_requested()) return readCancelled();
    if (GetFileType(file->fd) != FILE_TYPE_DISK || (info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY)) {
        return Error{Errc::Invalid, "media source must be a regular file", {}};
    }
    auto wide = [](DWORD high, DWORD low) { return (std::uint64_t(high) << 32) | low; };
    file->length = wide(info.nFileSizeHigh, info.nFileSizeLow);
    if (stop.stop_requested()) return readCancelled();
    FILE_BASIC_INFO basic{};
    const auto changed = GetFileInformationByHandleEx(file->fd, FileBasicInfo, &basic, sizeof(basic))
        ? static_cast<std::uint64_t>(basic.ChangeTime.QuadPart)
        : wide(info.ftCreationTime.dwHighDateTime, info.ftCreationTime.dwLowDateTime);
    if (stop.stop_requested()) return readCancelled();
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
    file->key += ":" + std::to_string(changed);
    const auto modified = wide(info.ftLastWriteTime.dwHighDateTime, info.ftLastWriteTime.dwLowDateTime);
    file->key += ":" + std::to_string(modified);
    opened.modifiedAt = static_cast<double>(modified / 10000) - 11644473600000.0;
    std::wstring name(32768, L'\0');
    const auto count = GetFinalPathNameByHandleW(file->fd, name.data(), static_cast<DWORD>(name.size()), FILE_NAME_NORMALIZED);
    if (!count || count >= name.size()) return Error{Errc::Internal, "cannot identify opened media", {}};
    name.resize(count);
    if (name.starts_with(L"\\\\?\\")) name.erase(0, 4);
    opened.canonicalPath = name;
#else
    static_assert(sizeof(off_t) >= 8);
    do {
        if (stop.stop_requested()) return readCancelled();
        file->fd = ::open(path.c_str(), O_RDONLY | O_CLOEXEC | O_NONBLOCK);
    } while (file->fd < 0 && errno == EINTR);
    if (file->fd < 0) return fileError({errno, std::generic_category()});
    struct stat info{};
    if (stop.stop_requested()) return readCancelled();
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
    file->length = static_cast<std::uint64_t>(info.st_size);
    opened.modifiedAt = static_cast<double>(modified.tv_sec) * 1000.0 + static_cast<double>(modified.tv_nsec) / 1000000.0;
#ifdef __APPLE__
    std::array<char, 4096> name{};
    if (::fcntl(file->fd, F_GETPATH, name.data()) != 0) return fileError({errno, std::generic_category()});
    opened.canonicalPath = name.data();
#else
    std::error_code pathError;
    opened.canonicalPath = fs::read_symlink("/proc/self/fd/" + std::to_string(file->fd), pathError);
    if (pathError) return fileError(pathError);
#endif
    file->key = "local:" + std::to_string(info.st_dev) + ":" + std::to_string(info.st_ino) + ":" +
        std::to_string(modified.tv_sec) + ":" + std::to_string(modified.tv_nsec) + ":" +
        std::to_string(changed.tv_sec) + ":" + std::to_string(changed.tv_nsec);
#endif
    file->key += ":" + std::to_string(file->length);
    if (stop.stop_requested()) return readCancelled();
    opened.source = std::move(file);
    return opened;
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
    std::uint64_t size() const noexcept override { return m_file->length; }
    std::uint64_t available(std::uint64_t offset) const noexcept override {
        return offset < size() ? size() - offset : 0;
    }
    Result<std::size_t> read(std::uint64_t offset, std::span<std::byte> into, std::stop_token stop) override {
        assert(detail::threadRole() == ThreadRole::Worker);
        if (detail::threadRole() != ThreadRole::Worker) {
            return Error{Errc::WrongThread, "media read requires a worker thread", {}};
        }
        if (stop.stop_requested()) return readCancelled();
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
            if (err == ERROR_OPERATION_ABORTED) return readCancelled();
            if (err == ERROR_HANDLE_EOF) return Error{Errc::Conflict, "media file shrank", {}};
            return fileError({static_cast<int>(err), std::system_category()});
        }
#else
        ssize_t count = 0;
        do {
            if (stop.stop_requested()) return readCancelled();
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

std::unique_ptr<ByteReader> OpenFile::openReader() const { return std::make_unique<LocalReader>(shared_from_this()); }
std::uint64_t MediaLease::size() const noexcept { return m_file ? m_file->size() : 0; }
std::string_view MediaLease::cacheKey() const noexcept { return m_file ? m_file->cacheKey() : std::string_view{}; }
std::unique_ptr<ByteReader> MediaLease::openReader() const { return m_file ? m_file->openReader() : nullptr; }
MediaVariant MediaLease::variant() const noexcept { return m_file ? m_file->variant() : MediaVariant::Original; }
std::string_view MediaLease::contentType() const noexcept { return m_file ? m_file->contentType() : std::string_view{}; }
bool MediaLease::complete() const noexcept { return m_file && m_file->complete(); }
Op<void> MediaLease::whenComplete() const {
    if (m_file) return m_file->whenComplete();
    Completion<void> completion;
    completion.complete(Error{Errc::Invalid, "empty lease", {}});
    return completion.operation();
}

} // namespace nodetool
