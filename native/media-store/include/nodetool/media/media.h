#pragma once

#include <nodetool/core/lane.h>

#include <chrono>
#include <filesystem>
#include <functional>
#include <memory>
#include <optional>
#include <span>
#include <stop_token>
#include <string>
#include <string_view>
#include <vector>

namespace nodetool {

// Immutable values passed between caller and store.
struct MediaRef {
    enum class Kind : std::uint8_t { Asset, File, Package };
    Kind kind = Kind::Asset;
    std::string id;
};
enum class MediaVariant : std::uint8_t { Original, Proxy, Thumbnail, Package };
enum class MediaUse : std::uint8_t { Picture, Audio, Thumbnail, Export };
struct MediaRequest {
    MediaUse use = MediaUse::Picture;
    Priority priority = Priority::Default;
};

// Value snapshot. Capability flags are fixed at open; mediaRoots may be extended via grantMediaRoot.
struct MediaGrants {
    std::string ownerId;
    std::string projectId;
    bool readAssetMedia = false;
    bool readPackageMedia = false;
    std::vector<std::filesystem::path> mediaRoots;
};

namespace detail { class LeaseSource; }

// One reading thread. The caller may request stop from another thread.
class ByteReader {
public:
    ByteReader() = default;
    ByteReader(const ByteReader&) = delete;
    ByteReader& operator=(const ByteReader&) = delete;
    virtual ~ByteReader() = default;
    virtual std::uint64_t size() const noexcept = 0;
    // Legacy readers conservatively advertise no nonblocking bytes.
    virtual std::uint64_t available(std::uint64_t) const noexcept { return 0; }
    virtual Result<std::size_t> read(std::uint64_t offset, std::span<std::byte> into,
                                     std::stop_token stop = {}) = 0;
    // A hint: these bytes are needed soon. Readers of complete files ignore it.
    virtual void prefetch(std::uint64_t, std::uint64_t) noexcept {}
    // Scheduling priority of this reader's transfers, for example pre-roll Default to visible Interactive.
    virtual void setPriority(Priority) noexcept {}
};

namespace detail {
// Thread-safe source. Implementations retain their own storage and synchronize it.
class LeaseSource {
public:
    virtual ~LeaseSource() = default;
    virtual std::uint64_t size() const noexcept = 0;
    virtual std::string_view cacheKey() const noexcept = 0;
    virtual MediaVariant variant() const noexcept = 0;
    virtual std::string_view contentType() const noexcept = 0;
    virtual bool complete() const noexcept = 0;
    virtual std::unique_ptr<ByteReader> openReader() const = 0;
    virtual Op<void> whenComplete() const = 0;
};
// Immutable handle metadata. File opening is allowed on Work and caller workers.
struct OpenedFile {
    std::shared_ptr<const LeaseSource> source;
    std::filesystem::path canonicalPath;
    double modifiedAt = 0;
};
Result<OpenedFile> openFile(const std::filesystem::path& path, std::stop_token stop = {});
bool pathInsideRoot(const std::filesystem::path& path, const std::filesystem::path& root);
std::optional<Error> checkMediaGrant(const MediaGrants& grants, const MediaRef& ref, bool canonicalizeFile = true);

// A native game asset in a server workspace, named by a File ref with the id
// workspace://<workspaceId>/games/<gameId>/assets/<sha256>[.ext]. Both ids are 32
// lowercase hex characters. The digest names the content: it is the revision, and the
// remote store refuses downloaded bytes that do not hash to it. A grant needs a project.
struct WorkspaceFile {
    std::string workspaceId;
    std::string path;
    std::string digest;
};
inline constexpr std::string_view kWorkspaceScheme = "workspace://";
bool isWorkspaceRef(const MediaRef& ref) noexcept;
Result<WorkspaceFile> parseWorkspaceRef(const MediaRef& ref);
} // namespace detail

// One owning thread per lease. Clones and readers independently pin the open descriptor.
class MediaLease {
public:
    static Result<MediaLease> openLocal(const std::filesystem::path& path, std::stop_token stop = {});
    ~MediaLease() = default;
    MediaLease(const MediaLease&) = delete;
    MediaLease& operator=(const MediaLease&) = delete;
    MediaLease(MediaLease&&) noexcept = default;
    MediaLease& operator=(MediaLease&&) noexcept = default;
    MediaLease clone() const { return MediaLease(m_file); }
    MediaVariant variant() const noexcept;
    std::string_view contentType() const noexcept;
    bool complete() const noexcept;
    Op<void> whenComplete() const;
    std::uint64_t size() const noexcept;
    std::string_view cacheKey() const noexcept;
    std::unique_ptr<ByteReader> openReader() const;

    explicit MediaLease(std::shared_ptr<const detail::LeaseSource> source) : m_file(std::move(source)) {}
private:
    // Lease clones and readers independently pin a source and can end in any order.
    std::shared_ptr<const detail::LeaseSource> m_file;
};

// Immutable progress snapshot.
struct MediaProgress {
    std::string cacheKey;
    std::uint64_t present = 0;
    std::uint64_t size = 0;
};

// Thread-safe. Implementations guard admission, resolution, grants, and progress state.
class MediaStore {
public:
    virtual ~MediaStore() = default;
    virtual Op<void> resolve(std::span<const MediaRef> refs, Priority priority = Priority::Default) = 0;
    virtual Op<MediaLease> acquire(MediaRef ref, MediaRequest request) = 0;
    virtual void prefetch(MediaRef ref, MediaRequest request) = 0;
    virtual Subscription watchProgress(std::shared_ptr<Receiver> on,
        std::function<void(const MediaProgress&)> fn) = 0;
    virtual MediaGrants grants() const { return {}; }
    virtual void setProject(std::string) {}
    virtual void grantMediaRoot(std::filesystem::path) {}
    virtual void requestStop() {}
    virtual void signOut() {}
    virtual std::filesystem::path compatibilityPath(const MediaLease&) const { return {}; }
    virtual ShutdownStatus shutdown(std::chrono::steady_clock::time_point) { return ShutdownStatus::Complete; }
};

} // namespace nodetool
