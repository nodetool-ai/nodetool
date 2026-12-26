#include "gap_files.h"

#include "unicode_nfc.h"

#include "nodetool/daemon/transport.h"
#include "nodetool/daemon/wire/paths.h"

#if !defined(_WIN32)

#include <cctype>
#include <cerrno>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <limits.h>
#include <utility>
#include <vector>

#include <dirent.h>
#include <fcntl.h>
#include <pwd.h>
#include <sys/file.h>
#include <sys/stat.h>
#include <unistd.h>
#if defined(__APPLE__)
#include <CoreFoundation/CoreFoundation.h>
#include <sys/clonefile.h>
#elif defined(__linux__)
#include <linux/fs.h>
#include <sys/ioctl.h>
#include <sys/syscall.h>
#ifndef FS_CASEFOLD_FL
#define FS_CASEFOLD_FL 0x40000000
#endif
#endif

// The POSIX half of gap_files.h.
namespace nodetool::daemon::server::gapfiles {
namespace {

namespace fs = std::filesystem;

// Owns one file descriptor (rule 6). One owning thread.
class File {
public:
    explicit File(int fd) noexcept : m_fd(fd) {}
    File(const File&) = delete;
    File& operator=(const File&) = delete;
    File(File&& other) noexcept : m_fd(std::exchange(other.m_fd, -1)) {}
    File& operator=(File&& other) noexcept {
        if (this != &other) {
            if (m_fd >= 0) (void)::close(m_fd);
            m_fd = std::exchange(other.m_fd, -1);
        }
        return *this;
    }
    ~File() {
        if (m_fd >= 0) (void)::close(m_fd);
    }
    int get() const noexcept { return m_fd; }
    int release() noexcept { return std::exchange(m_fd, -1); }
    bool valid() const noexcept { return m_fd >= 0; }

private:
    int m_fd = -1;
};

bool writeAll(int fd, const char* data, std::size_t size) {
    while (size > 0) {
        const ssize_t n = ::write(fd, data, size);
        if (n < 0) {
            if (errno == EINTR) continue;
            return false;
        }
        data += n;
        size -= static_cast<std::size_t>(n);
    }
    return true;
}

bool fullSyncFd(int fd) noexcept {
#if defined(__APPLE__)
    if (::fcntl(fd, F_FULLFSYNC) == 0) return true;
    if (errno != ENOTSUP && errno != EINVAL) return false;
#endif
    return ::fsync(fd) == 0;
}

// Every byte of `from` into the open `to`, then a sync.
bool copyInto(const fs::path& from, int to) {
    // A failed write ends the copy as a failure: the target is never reported whole.
    bool written = true;
    const bool read = readChunks(from, [to, &written](const char* data, std::size_t size) {
        if (written) written = writeAll(to, data, size);
    });
    return read && written && fullSyncFd(to);
}

} // namespace

FileFactsResult factsOfChecked(const fs::path& path) {
    struct stat info {};
    if (::lstat(path.c_str(), &info) != 0) {
        if (errno == ENOENT || errno == ENOTDIR) return {FileFactsStatus::NotFound, {}};
        return {FileFactsStatus::Error, {}};
    }
    FileFacts facts;
    facts.device = static_cast<std::uint64_t>(info.st_dev);
    facts.inode = static_cast<std::uint64_t>(info.st_ino);
    facts.size = static_cast<std::uint64_t>(info.st_size);
#if defined(__APPLE__)
    const timespec& mtime = info.st_mtimespec;
#else
    const timespec& mtime = info.st_mtim;
#endif
    facts.mtimeMs = static_cast<double>(mtime.tv_sec) * 1e3 + static_cast<double>(mtime.tv_nsec) / 1e6;
    facts.regular = S_ISREG(info.st_mode);
    return {FileFactsStatus::Ok, facts};
}

std::optional<FileFacts> factsOf(const fs::path& path) {
    const FileFactsResult res = factsOfChecked(path);
    if (res.status != FileFactsStatus::Ok) return std::nullopt;
    return res.facts;
}

bool readChunks(const fs::path& path, const std::function<void(const char*, std::size_t)>& chunk) {
    const File in(::open(path.c_str(), O_RDONLY | O_CLOEXEC));
    if (!in.valid()) return false;
    std::vector<char> buffer(1U << 16U);
    while (true) {
        const ssize_t n = ::read(in.get(), buffer.data(), buffer.size());
        if (n < 0) {
            if (errno == EINTR) continue;
            return false;
        }
        if (n == 0) return true;
        chunk(buffer.data(), static_cast<std::size_t>(n));
    }
}

Created createExclusive(const fs::path& path) {
    const File file(::open(path.c_str(), O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC, 0644));
    if (file.valid()) return Created::Done;
    return errno == EEXIST ? Created::Exists : Created::Failed;
}

Created makeDirectory(const fs::path& path) {
    if (::mkdir(path.c_str(), 0755) == 0) return Created::Done;
    return errno == EEXIST ? Created::Exists : Created::Failed;
}

Created makePrivateDirectory(const fs::path& path) {
    if (::mkdir(path.c_str(), 0700) == 0) return Created::Done;
    return errno == EEXIST ? Created::Exists : Created::Failed;
}

bool removeEmptyDirectory(const fs::path& path) noexcept {
    if (::rmdir(path.c_str()) == 0) return true;
    return errno == ENOENT;
}

bool copyBytes(const fs::path& from, const fs::path& to) {
    const File out(::open(to.c_str(), O_WRONLY | O_TRUNC | O_CLOEXEC));
    return out.valid() && copyInto(from, out.get());
}

bool fillFrom(const fs::path& source, const fs::path& staging) {
    // CARBON-ASSET-CPP-4: open existing staging regular file with O_NOFOLLOW so a leaf
    // symlink cannot redirect the write outside the staging directory.
    const File out(::open(staging.c_str(), O_WRONLY | O_TRUNC | O_NOFOLLOW | O_CLOEXEC));
    if (!out.valid()) return false;
    struct stat st {};
    if (::fstat(out.get(), &st) != 0 || !S_ISREG(st.st_mode)) return false;
    return copyInto(source, out.get());
}

bool writeFileAtomic(const fs::path& path, const std::string& text) {
    // A new file under a name nobody can predict: a link at the name is never
    // followed, and the rename replaces a link at `path` itself.
    const fs::path temp = path.string() + "." + transport::randomHex32() + ".tmp";
    {
        const File file(::open(temp.c_str(), O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0644));
        if (!file.valid()) return false;
        if (!writeAll(file.get(), text.data(), text.size()) || !fullSyncFd(file.get())) {
            (void)::unlink(temp.c_str());
            return false;
        }
    }
    if (::rename(temp.c_str(), path.c_str()) == 0) return true;
    (void)::unlink(temp.c_str());
    return false;
}

bool syncFile(const fs::path& path) {
    const File file(::open(path.c_str(), O_RDONLY | O_CLOEXEC));
    return file.valid() && fullSyncFd(file.get());
}

bool syncDirectory(const fs::path& dir) {
    const File file(::open(dir.c_str(), O_RDONLY | O_DIRECTORY | O_CLOEXEC));
    return file.valid() && fullSyncFd(file.get());
}

bool probeDirectorySync(const fs::path& dir) { return syncDirectory(dir); }

bool writeFileDurable(const fs::path& path, std::string_view data) {
    const fs::path temp = path.string() + "." + transport::randomHex32() + ".tmp";
    {
        const File file(::open(temp.c_str(), O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0644));
        if (!file.valid()) return false;
        if (!writeAll(file.get(), data.data(), data.size()) || !fullSyncFd(file.get())) {
            (void)::unlink(temp.c_str());
            return false;
        }
    }
    if (::rename(temp.c_str(), path.c_str()) != 0) {
        (void)::unlink(temp.c_str());
        return false;
    }
    return syncDirectory(path.parent_path());
}

PlaceResult copyFileDurableChecked(const fs::path& from, const fs::path& to) {
    const fs::path temp = to.string() + "." + transport::randomHex32() + ".tmp";
    {
        const File file(::open(temp.c_str(), O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0644));
        if (!file.valid()) return PlaceResult::Failed;
        if (!copyInto(from, file.get())) {
            (void)::unlink(temp.c_str());
            return PlaceResult::Failed;
        }
    }
    if (::rename(temp.c_str(), to.c_str()) != 0) {
        (void)::unlink(temp.c_str());
        return PlaceResult::Failed;
    }
    return syncDirectory(to.parent_path()) ? PlaceResult::Done : PlaceResult::SyncFailed;
}

bool copyFileDurable(const fs::path& from, const fs::path& to) {
    return copyFileDurableChecked(from, to) == PlaceResult::Done;
}

PlaceResult moveFileNoOverwrite(const fs::path& from, const fs::path& to) {
    const auto syncParents = [&]() -> PlaceResult {
        const fs::path toParent = to.parent_path();
        const fs::path fromParent = from.parent_path();
        if (!syncDirectory(toParent)) return PlaceResult::SyncFailed;
        if (fromParent != toParent && !syncDirectory(fromParent)) return PlaceResult::SyncFailed;
        return PlaceResult::Done;
    };
    const auto mapMissing = [&]() -> PlaceResult {
        struct stat st {};
        if (::lstat(from.c_str(), &st) != 0 && errno == ENOENT) return PlaceResult::Missing;
        return PlaceResult::Failed;
    };

    // W3P3-1: require atomic exclusive rename directly; never fall back to racy link()+unlink().
#if defined(__APPLE__)
    if (::renamex_np(from.c_str(), to.c_str(), RENAME_EXCL) == 0) {
        return syncParents();
    }
    if (errno == EEXIST) return PlaceResult::Exists;
    if (errno == ENOENT) return mapMissing();
    return PlaceResult::Failed;
#elif defined(__linux__) && defined(SYS_renameat2) && defined(RENAME_NOREPLACE)
    if (::syscall(SYS_renameat2, AT_FDCWD, from.c_str(), AT_FDCWD, to.c_str(), RENAME_NOREPLACE) == 0) {
        return syncParents();
    }
    if (errno == EEXIST) return PlaceResult::Exists;
    if (errno == ENOENT) return mapMissing();
    return PlaceResult::Failed;
#else
    (void)syncParents;
    (void)mapMissing;
    return PlaceResult::Failed;
#endif
}

PlaceResult replaceFileDurable(const fs::path& from, const fs::path& to) {
    if (::rename(from.c_str(), to.c_str()) != 0) {
        struct stat st {};
        if (errno == ENOENT && ::lstat(from.c_str(), &st) != 0 && errno == ENOENT) {
            return PlaceResult::Missing;
        }
        return PlaceResult::Failed;
    }
    const fs::path toParent = to.parent_path();
    const fs::path fromParent = from.parent_path();
    if (!syncDirectory(toParent)) return PlaceResult::SyncFailed;
    if (fromParent != toParent && !syncDirectory(fromParent)) return PlaceResult::SyncFailed;
    return PlaceResult::Done;
}

StageCopyResult stageFileCopyToPathDurable(const fs::path& from, const fs::path& stagePath,
                                           const std::function<bool(const FileFacts&)>& onCreated) {
    StageCopyResult result;
    const File out(::open(stagePath.c_str(), O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0644));
    if (!out.valid()) {
        result.status = (errno == EEXIST) ? StageCopyStatus::Exists : StageCopyStatus::Failed;
        return result;
    }

    struct stat outInfo {};
    if (::fstat(out.get(), &outInfo) != 0 || !S_ISREG(outInfo.st_mode)) {
        (void)::unlink(stagePath.c_str());
        return result;
    }
    FileFacts createdFacts;
    createdFacts.device = static_cast<std::uint64_t>(outInfo.st_dev);
    createdFacts.inode = static_cast<std::uint64_t>(outInfo.st_ino);
    createdFacts.regular = true;

    auto unlinkIfOwned = [&]() {
        struct stat cur {};
        if (::lstat(stagePath.c_str(), &cur) == 0 && S_ISREG(cur.st_mode) &&
            static_cast<std::uint64_t>(cur.st_dev) == createdFacts.device &&
            static_cast<std::uint64_t>(cur.st_ino) == createdFacts.inode) {
            (void)::unlink(stagePath.c_str());
        }
    };

    // W3P5-1: persist (device, inode) ownership immediately upon exclusive creation BEFORE copying bytes.
    if (onCreated && !onCreated(createdFacts)) {
        unlinkIfOwned();
        return result;
    }

    // W3P5-2: hash the exact bytes read from `from` and written into `stagePath`.
    std::string content;
    bool written = true;
    const bool readOk = readChunks(from, [&](const char* data, std::size_t size) {
        if (!written) return;
        if (!writeAll(out.get(), data, size)) {
            written = false;
            return;
        }
        content.append(data, size);
    });
    if (!readOk || !written || !fullSyncFd(out.get())) {
        unlinkIfOwned();
        return result;
    }
    createdFacts.size = static_cast<std::uint64_t>(content.size());
    result.status = StageCopyStatus::Done;
    result.facts = createdFacts;
    result.sha256 = wire::sha256Hex(content);
    return result;
}

bool stageFileCopyDurable(const fs::path& from, const fs::path& nearTo,
                          fs::path& outTempPath, FileFacts& outTempFacts) {
    fs::path temp = nearTo.string() + "." + transport::randomHex32() + ".tmp";
    const StageCopyResult res = stageFileCopyToPathDurable(from, temp);
    if (res.status != StageCopyStatus::Done) return false;
    outTempPath = std::move(temp);
    outTempFacts = res.facts;
    return true;
}

PlaceResult copyFileDurableNoOverwrite(const fs::path& from, const fs::path& to) {
    fs::path temp;
    FileFacts facts;
    if (!stageFileCopyDurable(from, to, temp, facts)) return PlaceResult::Failed;
    const PlaceResult placed = moveFileNoOverwrite(temp, to);
    if (placed != PlaceResult::Done && placed != PlaceResult::SyncFailed) {
        (void)::unlink(temp.c_str());
    }
    return placed;
}

namespace {

std::optional<fs::path> kernelPathOfFd(int fd) {
#if defined(__APPLE__)
    char buf[PATH_MAX];
    if (::fcntl(fd, F_GETPATH, buf) != 0) return std::nullopt;
    return fs::path(buf);
#elif defined(__linux__)
    const std::string link = "/proc/self/fd/" + std::to_string(fd);
    std::vector<char> buf(PATH_MAX);
    while (true) {
        const ssize_t n = ::readlink(link.c_str(), buf.data(), buf.size());
        if (n < 0) return std::nullopt;
        if (static_cast<std::size_t>(n) < buf.size()) {
            return fs::path(std::string(buf.data(), static_cast<std::size_t>(n)));
        }
        buf.resize(buf.size() * 2);
    }
#else
    (void)fd;
    return std::nullopt;
#endif
}

} // namespace

ConfinedRoot::ConfinedRoot(std::intptr_t handle, fs::path canonicalPath, std::string kernelPath) noexcept
    : m_handle(handle), m_path(std::move(canonicalPath)), m_kernelPath(std::move(kernelPath)) {}

ConfinedRoot::ConfinedRoot(ConfinedRoot&& other) noexcept
    : m_handle(std::exchange(other.m_handle, -1)),
      m_path(std::move(other.m_path)),
      m_kernelPath(std::move(other.m_kernelPath)) {}

ConfinedRoot& ConfinedRoot::operator=(ConfinedRoot&& other) noexcept {
    if (this != &other) {
        reset();
        m_handle = std::exchange(other.m_handle, -1);
        m_path = std::move(other.m_path);
        m_kernelPath = std::move(other.m_kernelPath);
    }
    return *this;
}

ConfinedRoot::~ConfinedRoot() { reset(); }

bool ConfinedRoot::valid() const noexcept { return m_handle >= 0; }

void ConfinedRoot::reset() noexcept {
    if (m_handle >= 0) {
        (void)::close(static_cast<int>(m_handle));
        m_handle = -1;
    }
}

DirIdentity dirIdentityOf(const fs::path& dir) noexcept {
    if (!dir.is_absolute()) return {};
    const File fd(::open(dir.c_str(), O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC));
    if (!fd.valid()) return {};
    struct stat st {};
    if (::fstat(fd.get(), &st) != 0 || !S_ISDIR(st.st_mode)) return {};
    return DirIdentity{static_cast<std::uint64_t>(st.st_dev), static_cast<std::uint64_t>(st.st_ino), true};
}

std::optional<ConfinedRoot> ConfinedRoot::openAuthorized(const fs::path& directory,
                                                         const std::vector<AuthorizedRoot>& authorizedRoots,
                                                         DirIdentity expectedDirIdentity) {
    if (!directory.is_absolute() || authorizedRoots.empty()) return std::nullopt;
    File dir(::open(directory.c_str(), O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC));
    if (!dir.valid()) return std::nullopt;
    struct stat dirStat {};
    if (::fstat(dir.get(), &dirStat) != 0 || !S_ISDIR(dirStat.st_mode)) return std::nullopt;
    const DirIdentity openedId{static_cast<std::uint64_t>(dirStat.st_dev), static_cast<std::uint64_t>(dirStat.st_ino), true};
    if (expectedDirIdentity.valid && openedId != expectedDirIdentity) {
        return std::nullopt;
    }

    auto openedCanon = kernelPathOfFd(dir.get());
    if (!openedCanon) {
        std::error_code ec;
        const fs::path canon = fs::canonical(directory, ec);
        struct stat checkStat {};
        if (ec || ::stat(canon.c_str(), &checkStat) != 0 ||
            checkStat.st_dev != dirStat.st_dev || checkStat.st_ino != dirStat.st_ino) {
            return std::nullopt;
        }
        openedCanon = canon;
    }

    for (const AuthorizedRoot& authRoot : authorizedRoots) {
        if (!authRoot.path.is_absolute()) continue;
        File rootFd(::open(authRoot.path.c_str(), O_RDONLY | O_DIRECTORY | O_CLOEXEC));
        if (!rootFd.valid()) continue;
        struct stat rootStat {};
        if (::fstat(rootFd.get(), &rootStat) != 0 || !S_ISDIR(rootStat.st_mode)) continue;
        const DirIdentity rootId{static_cast<std::uint64_t>(rootStat.st_dev), static_cast<std::uint64_t>(rootStat.st_ino), true};
        // N3: if this root's live directory identity was pinned at adoption, refuse any redirected/replaced tree.
        if (authRoot.pinnedIdentity.valid && rootId != authRoot.pinnedIdentity) {
            continue;
        }

        // Exact handle identity match with an authorized root.
        if (openedId == rootId) {
            return ConfinedRoot(static_cast<std::intptr_t>(dir.release()), *openedCanon, wire::pathUtf8(*openedCanon));
        }

        auto rootCanon = kernelPathOfFd(rootFd.get());
        if (!rootCanon) {
            std::error_code ec;
            const fs::path canon = fs::canonical(authRoot.path, ec);
            if (ec) continue;
            rootCanon = canon;
        }

        const fs::path rel = openedCanon->lexically_relative(*rootCanon);
        if (rel.empty() || *rel.begin() == ".." || rel == ".") continue;

        // Walk from rootFd with O_NOFOLLOW to prove `dir` is reachable without symlinks
        // and matches the exact opened `(st_dev, st_ino)`.
        File cursor(std::move(rootFd));
        bool ok = true;
        for (const auto& part : rel) {
            const std::string name = wire::pathUtf8(part);
            if (name.empty() || name == "." || name == "..") { ok = false; break; }
            File next(::openat(cursor.get(), name.c_str(), O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC));
            if (!next.valid()) { ok = false; break; }
            cursor = std::move(next);
        }
        struct stat walkedStat {};
        if (ok && ::fstat(cursor.get(), &walkedStat) == 0 &&
            walkedStat.st_dev == dirStat.st_dev && walkedStat.st_ino == dirStat.st_ino) {
            return ConfinedRoot(static_cast<std::intptr_t>(dir.release()), *openedCanon, wire::pathUtf8(*openedCanon));
        }
    }
    return std::nullopt;
}

std::optional<std::string> copyConfinedFileDurable(const ConfinedRoot& root, const fs::path& relative, const fs::path& dest) {
    if (!root.valid() || relative.empty() || relative.is_absolute()) return std::nullopt;
    std::vector<std::string> parts;
    for (const auto& part : relative) {
        const std::string name = wire::pathUtf8(part);
        if (name.empty() || name == "." || name == "..") return std::nullopt;
        parts.push_back(name);
    }
    if (parts.empty()) return std::nullopt;

    // N3: start directly from the already-opened & verified root fd (zero pathname reopen).
    int parentFd = static_cast<int>(root.nativeHandle());
    File ownedSubdir(-1);
    for (std::size_t i = 0; i + 1 < parts.size(); ++i) {
        File next(::openat(parentFd, parts[i].c_str(), O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC));
        if (!next.valid()) return std::nullopt;
        ownedSubdir = std::move(next);
        parentFd = ownedSubdir.get();
    }

    const File in(::openat(parentFd, parts.back().c_str(), O_RDONLY | O_NOFOLLOW | O_CLOEXEC));
    if (!in.valid()) return std::nullopt;
    struct stat info {};
    if (::fstat(in.get(), &info) != 0 || !S_ISREG(info.st_mode)) return std::nullopt;

    const fs::path temp = dest.string() + "." + transport::randomHex32() + ".tmp";
    std::string content;
    if (info.st_size > 0 && static_cast<std::uint64_t>(info.st_size) < (64ULL << 20U)) {
        content.reserve(static_cast<std::size_t>(info.st_size));
    }
    {
        const File out(::open(temp.c_str(), O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0644));
        if (!out.valid()) return std::nullopt;
        std::vector<char> buffer(1U << 16U);
        while (true) {
            const ssize_t n = ::read(in.get(), buffer.data(), buffer.size());
            if (n < 0) {
                if (errno == EINTR) continue;
                (void)::unlink(temp.c_str());
                return std::nullopt;
            }
            if (n == 0) break;
            if (!writeAll(out.get(), buffer.data(), static_cast<std::size_t>(n))) {
                (void)::unlink(temp.c_str());
                return std::nullopt;
            }
            content.append(buffer.data(), static_cast<std::size_t>(n));
        }
        if (!fullSyncFd(out.get())) {
            (void)::unlink(temp.c_str());
            return std::nullopt;
        }
    }
    if (::rename(temp.c_str(), dest.c_str()) != 0) {
        (void)::unlink(temp.c_str());
        return std::nullopt;
    }
    if (!syncDirectory(dest.parent_path())) return std::nullopt;
    return wire::sha256Hex(content);
}

std::string foldPathCaseInsensitive(std::string_view utf8) {
#if defined(__APPLE__)
    // N15: match APFS case-insensitive & normalization-insensitive path identity using
    // CoreFoundation NFD normalization + Unicode case folding.
    const CFStringRef cf = CFStringCreateWithBytes(
        kCFAllocatorDefault, reinterpret_cast<const UInt8*>(utf8.data()),
        static_cast<CFIndex>(utf8.size()), kCFStringEncodingUTF8, false);
    if (cf != nullptr) {
        const CFMutableStringRef mut = CFStringCreateMutableCopy(kCFAllocatorDefault, 0, cf);
        CFRelease(cf);
        if (mut != nullptr) {
            CFStringNormalize(mut, kCFStringNormalizationFormD);
            CFStringFold(mut, kCFCompareCaseInsensitive, nullptr);
            CFStringNormalize(mut, kCFStringNormalizationFormD);
            const CFIndex len = CFStringGetLength(mut);
            const CFIndex maxSize = CFStringGetMaximumSizeForEncoding(len, kCFStringEncodingUTF8) + 1;
            std::string out(static_cast<std::size_t>(maxSize), '\0');
            if (CFStringGetCString(mut, out.data(), maxSize, kCFStringEncodingUTF8)) {
                out.resize(std::strlen(out.c_str()));
                CFRelease(mut);
                return out;
            }
            CFRelease(mut);
        }
    }
#endif
    // CARBON-ASSET-CPP-6: Unicode NFC + Unicode Simple_Lowercase_Mapping fallback for Linux casefold dirs.
    return unicode::toLowerUnicode(unicode::normalizeNfc(utf8));
}

std::string foldPathLowercase(std::string_view utf8) {
    return foldPathCaseInsensitive(utf8);
}

bool isLinuxCasefoldDir(const fs::path& dir) noexcept {
#if defined(__linux__)
    const File fd(::open(dir.c_str(), O_RDONLY | O_DIRECTORY | O_CLOEXEC));
    if (!fd.valid()) return false;
    unsigned int flags = 0;
    if (::ioctl(fd.get(), FS_IOC_GETFLAGS, &flags) != 0) return false;
    return (flags & FS_CASEFOLD_FL) != 0;
#else
    (void)dir;
    return false;
#endif
}

FileHashResult sha256FileChecked(const fs::path& path) {
    struct stat st {};
    if (::lstat(path.c_str(), &st) != 0) {
        if (errno == ENOENT || errno == ENOTDIR) return {HashStatus::Absent, {}};
        return {HashStatus::IoError, {}};
    }
    if (!S_ISREG(st.st_mode)) return {HashStatus::IoError, {}};

    const File fd(::open(path.c_str(), O_RDONLY | O_NOFOLLOW | O_CLOEXEC));
    if (!fd.valid()) {
        if (errno == ENOENT) return {HashStatus::Absent, {}};
        return {HashStatus::IoError, {}};
    }
    std::string content;
    if (st.st_size > 0 && static_cast<std::uint64_t>(st.st_size) < (64ULL << 20U)) {
        content.reserve(static_cast<std::size_t>(st.st_size));
    }
    std::vector<char> buffer(1U << 16U);
    while (true) {
        const ssize_t n = ::read(fd.get(), buffer.data(), buffer.size());
        if (n < 0) {
            if (errno == EINTR) continue;
            return {HashStatus::IoError, {}};
        }
        if (n == 0) break;
        content.append(buffer.data(), static_cast<std::size_t>(n));
    }
    return {HashStatus::Ok, wire::sha256Hex(content)};
}

std::optional<std::string> sha256File(const fs::path& path) {
    auto res = sha256FileChecked(path);
    if (res.status != HashStatus::Ok) return std::nullopt;
    return std::move(res.hash);
}

Renamed renameExclusive(const fs::path& from, const fs::path& to) {
#if defined(__APPLE__)
    const int result = ::renamex_np(from.c_str(), to.c_str(), RENAME_EXCL);
#elif defined(__linux__) && defined(SYS_renameat2)
    const int result = static_cast<int>(::syscall(SYS_renameat2, AT_FDCWD, from.c_str(), AT_FDCWD, to.c_str(), 1U /* RENAME_NOREPLACE */));
#else
    errno = ENOSYS;
    const int result = -1;
#endif
    if (result == 0) return Renamed::Done;
    if (errno == EEXIST) return Renamed::Exists;
    if (errno == EINVAL || errno == ENOTSUP || errno == ENOSYS) return Renamed::Refused;
    return Renamed::Failed;
}

bool replaceFile(const fs::path& from, const fs::path& to) { return ::rename(from.c_str(), to.c_str()) == 0; }

void removeFile(const fs::path& path) noexcept { (void)::unlink(path.c_str()); }

bool unlinkFile(const fs::path& path) noexcept {
    if (::unlink(path.c_str()) == 0) return true;
    return errno == ENOENT;
}

DisposeResult disposeRegularFileIfHashMatches(const fs::path& path, std::string_view expectedHash) {
    struct stat lst {};
    if (::lstat(path.c_str(), &lst) != 0) {
        return (errno == ENOENT || errno == ENOTDIR) ? DisposeResult::Clean : DisposeResult::Failed;
    }
    if (!S_ISREG(lst.st_mode)) return DisposeResult::Divergent;

    const File fd(::open(path.c_str(), O_RDONLY | O_NOFOLLOW | O_CLOEXEC));
    if (!fd.valid()) {
        return (errno == ENOENT || errno == ENOTDIR) ? DisposeResult::Clean : DisposeResult::Failed;
    }
    struct stat fst {};
    if (::fstat(fd.get(), &fst) != 0 || !S_ISREG(fst.st_mode) ||
        fst.st_dev != lst.st_dev || fst.st_ino != lst.st_ino) {
        return DisposeResult::Divergent;
    }
    // W3P6-2: acquire non-blocking advisory exclusive lock so cooperative writers are detected.
    // Note: POSIX kernels cannot block an uncooperative process holding an already-open writable
    // fd from writing after read without leaking the file indefinitely; we re-check fstat+lstat
    // identity, size, and mtime immediately before unlink to narrow the window as far as POSIX allows.
    if (::flock(fd.get(), LOCK_EX | LOCK_NB) != 0) {
        if (errno == EWOULDBLOCK || errno == EAGAIN) return DisposeResult::Busy;
    }

    std::string content;
    if (fst.st_size > 0 && static_cast<std::uint64_t>(fst.st_size) < (64ULL << 20U)) {
        content.reserve(static_cast<std::size_t>(fst.st_size));
    }
    std::vector<char> buffer(1U << 16U);
    while (true) {
        const ssize_t n = ::read(fd.get(), buffer.data(), buffer.size());
        if (n < 0) {
            if (errno == EINTR) continue;
            return DisposeResult::Failed;
        }
        if (n == 0) break;
        content.append(buffer.data(), static_cast<std::size_t>(n));
    }
    if (wire::sha256Hex(content) != expectedHash) return DisposeResult::Divergent;

    struct stat postFst {};
    struct stat postLst {};
    if (::fstat(fd.get(), &postFst) != 0 || ::lstat(path.c_str(), &postLst) != 0) {
        return (errno == ENOENT) ? DisposeResult::Clean : DisposeResult::Failed;
    }
    if (postLst.st_dev != fst.st_dev || postLst.st_ino != fst.st_ino ||
        postFst.st_size != static_cast<off_t>(content.size())
#if defined(__APPLE__)
        || postFst.st_mtimespec.tv_sec != fst.st_mtimespec.tv_sec ||
        postFst.st_mtimespec.tv_nsec != fst.st_mtimespec.tv_nsec
#else
        || postFst.st_mtim.tv_sec != fst.st_mtim.tv_sec ||
        postFst.st_mtim.tv_nsec != fst.st_mtim.tv_nsec
#endif
    ) {
        return DisposeResult::Divergent;
    }
    if (!unlinkFile(path)) return DisposeResult::Failed;
    const fs::path parent = path.parent_path();
    std::error_code ec;
    if (!parent.empty() && fs::exists(parent, ec) && !syncDirectory(parent)) {
        return DisposeResult::Failed;
    }
    return DisposeResult::Clean;
}

namespace {

// Opens `folder` step-by-step from `/` with O_NOFOLLOW | O_DIRECTORY on every
// raw component (NO lexically_normal(), explicitly rejecting `.` and `..`) so
// neither symlink ancestors nor `symlink/..` paths can redirect operations (T13P2-6).
File openDirNoFollow(const fs::path& folder) {
    if (!folder.is_absolute()) return File(-1);
    std::vector<std::string> parts;
    for (const auto& part : folder) {
        const std::string name = wire::pathUtf8(part);
        if (name.empty() || name == "/") continue;
        if (name == "." || name == "..") return File(-1);
        parts.push_back(name);
    }
    if (parts.empty()) return File(-1);
#if defined(__APPLE__)
    if (parts[0] == "var" || parts[0] == "tmp" || parts[0] == "etc") {
        parts.insert(parts.begin(), "private");
    }
#endif
    File cur(::open("/", O_RDONLY | O_DIRECTORY | O_CLOEXEC));
    if (!cur.valid()) return File(-1);
    for (const std::string& name : parts) {
        File next(::openat(cur.get(), name.c_str(), O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC));
        if (!next.valid()) return File(-1);
        cur = std::move(next);
    }
    return cur;
}

bool removeOpenedSubtree(int dirFd) {
    const int dupFd = ::dup(dirFd);
    if (dupFd < 0) return false;
    // RAII owner for DIR* (takes ownership of dupFd on success).
    DIR* rawDir = ::fdopendir(dupFd);
    if (rawDir == nullptr) {
        (void)::close(dupFd);
        return false;
    }
    const std::unique_ptr<DIR, int (*)(DIR*)> dir(rawDir, &::closedir);
    while (true) {
        errno = 0;
        const dirent* entry = ::readdir(dir.get());
        if (entry == nullptr) {
            return errno == 0;
        }
        const std::string_view name(entry->d_name);
        if (name == "." || name == "..") continue;
        // unlinkat(0) removes regular files and symlinks without ever following symlinks.
        if (::unlinkat(dirFd, entry->d_name, 0) == 0) continue;
        if (errno == ENOENT) continue;
        if (errno != EISDIR && errno != EPERM) return false;
        {
            File sub(::openat(dirFd, entry->d_name, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC));
            if (!sub.valid()) return false;
            if (!removeOpenedSubtree(sub.get())) return false;
        }
        if (::unlinkat(dirFd, entry->d_name, AT_REMOVEDIR) != 0 && errno != ENOENT) return false;
    }
}

bool isPlainChildName(std::string_view name) noexcept {
    return !name.empty() && name != "." && name != ".." &&
           name.find('/') == std::string_view::npos &&
           name.find('\0') == std::string_view::npos;
}

std::optional<std::vector<std::string>> splitSafeRelative(const fs::path& relative) {
    if (relative.empty() || relative.is_absolute()) return std::nullopt;
    std::vector<std::string> parts;
    for (const auto& part : relative) {
        const std::string name = wire::pathUtf8(part);
        if (!isPlainChildName(name)) return std::nullopt;
        parts.push_back(name);
    }
    if (parts.empty()) return std::nullopt;
    return parts;
}

FileFacts factsFromStat(const struct stat& info) noexcept {
    FileFacts facts;
    facts.device = static_cast<std::uint64_t>(info.st_dev);
    facts.inode = static_cast<std::uint64_t>(info.st_ino);
    facts.size = static_cast<std::uint64_t>(info.st_size);
#if defined(__APPLE__)
    const timespec& mtime = info.st_mtimespec;
#else
    const timespec& mtime = info.st_mtim;
#endif
    facts.mtimeMs = static_cast<double>(mtime.tv_sec) * 1e3 + static_cast<double>(mtime.tv_nsec) / 1e6;
    facts.regular = S_ISREG(info.st_mode);
    return facts;
}

} // namespace

PinnedDir::PinnedDir(std::intptr_t handle, fs::path path) noexcept
    : m_handle(handle), m_path(std::move(path)) {}

PinnedDir::PinnedDir(PinnedDir&& other) noexcept
    : m_handle(std::exchange(other.m_handle, -1)), m_path(std::move(other.m_path)) {}

PinnedDir& PinnedDir::operator=(PinnedDir&& other) noexcept {
    if (this != &other) {
        reset();
        m_handle = std::exchange(other.m_handle, -1);
        m_path = std::move(other.m_path);
    }
    return *this;
}

PinnedDir::~PinnedDir() { reset(); }

bool PinnedDir::valid() const noexcept { return m_handle >= 0; }

void PinnedDir::reset() noexcept {
    if (m_handle >= 0) {
        (void)::close(static_cast<int>(m_handle));
        m_handle = -1;
    }
}

std::optional<PinnedDir> PinnedDir::openNoFollow(const fs::path& dir) {
    File fd = openDirNoFollow(dir);
    if (!fd.valid()) return std::nullopt;
    return PinnedDir(static_cast<std::intptr_t>(fd.release()), dir);
}

std::optional<PinnedDir> PinnedDir::duplicate() const {
    if (!valid()) return std::nullopt;
    const int dupFd = ::fcntl(static_cast<int>(m_handle), F_DUPFD_CLOEXEC, 0);
    if (dupFd < 0) return std::nullopt;
    return PinnedDir(static_cast<std::intptr_t>(dupFd), m_path);
}

std::optional<PinnedDir> PinnedDir::openChildDir(std::string_view name) const {
    if (!valid() || !isPlainChildName(name)) return std::nullopt;
    const std::string childName(name);
    File child(::openat(static_cast<int>(m_handle), childName.c_str(), O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC));
    if (!child.valid()) return std::nullopt;
    return PinnedDir(static_cast<std::intptr_t>(child.release()), m_path / wire::pathFromUtf8(childName));
}

std::optional<PinnedDir> PinnedDir::openRelativeDir(const fs::path& relative) const {
    if (!valid()) return std::nullopt;
    if (relative.empty()) return duplicate();
    const auto parts = splitSafeRelative(relative);
    if (!parts) return std::nullopt;
    std::optional<PinnedDir> current = duplicate();
    if (!current) return std::nullopt;
    for (const std::string& part : *parts) {
        current = current->openChildDir(part);
        if (!current) return std::nullopt;
    }
    return current;
}

std::optional<PinnedDir> PinnedDir::openOrCreateRelativeDir(const fs::path& relative) const {
    if (!valid()) return std::nullopt;
    if (relative.empty()) return duplicate();
    const auto parts = splitSafeRelative(relative);
    if (!parts) return std::nullopt;
    std::optional<PinnedDir> current = duplicate();
    if (!current) return std::nullopt;
    for (const std::string& part : *parts) {
        auto child = current->openChildDir(part);
        if (!child) {
            if (errno != ENOENT) return std::nullopt;
            const bool created = ::mkdirat(static_cast<int>(current->m_handle), part.c_str(), 0755) == 0;
            if (!created && errno != EEXIST) return std::nullopt;
            if (created) (void)fullSyncFd(static_cast<int>(current->m_handle));
            child = current->openChildDir(part);
            if (!child) return std::nullopt;
        }
        current = std::move(child);
    }
    return current;
}

FileFactsResult PinnedDir::statEntry(std::string_view name) const {
    if (!valid() || !isPlainChildName(name)) return {FileFactsStatus::Error, {}};
    const std::string entryName(name);
    struct stat info {};
    if (::fstatat(static_cast<int>(m_handle), entryName.c_str(), &info, AT_SYMLINK_NOFOLLOW) != 0) {
        if (errno == ENOENT || errno == ENOTDIR) return {FileFactsStatus::NotFound, {}};
        return {FileFactsStatus::Error, {}};
    }
    return {FileFactsStatus::Ok, factsFromStat(info)};
}

bool PinnedDir::sync() const noexcept {
    return valid() && fullSyncFd(static_cast<int>(m_handle));
}

bool PinnedDir::syncEntry(std::string_view name) const noexcept {
    if (!valid() || !isPlainChildName(name)) return false;
    try {
        const std::string entryName(name);
        const File fd(::openat(static_cast<int>(m_handle), entryName.c_str(), O_RDONLY | O_NOFOLLOW | O_CLOEXEC));
        if (!fd.valid()) return false;
        struct stat st {};
        if (::fstat(fd.get(), &st) != 0 || !S_ISREG(st.st_mode)) return false;
        return fullSyncFd(fd.get());
    } catch (...) {
        return false;
    }
}

Created PinnedDir::createExclusiveEntry(std::string_view name) const {
    if (!valid() || !isPlainChildName(name)) return Created::Failed;
    const std::string entryName(name);
    const File file(::openat(static_cast<int>(m_handle), entryName.c_str(),
                             O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0644));
    if (file.valid()) return Created::Done;
    return errno == EEXIST ? Created::Exists : Created::Failed;
}

bool PinnedDir::readRegularFileChunks(std::string_view name,
                                      const std::function<void(const char*, std::size_t)>& chunk,
                                      FileFacts* outFacts) const {
    if (!valid() || !isPlainChildName(name)) return false;
    const std::string fileName(name);
    const File in(::openat(static_cast<int>(m_handle), fileName.c_str(), O_RDONLY | O_NOFOLLOW | O_CLOEXEC));
    if (!in.valid()) return false;
    struct stat info {};
    if (::fstat(in.get(), &info) != 0 || !S_ISREG(info.st_mode)) return false;
    if (outFacts != nullptr) *outFacts = factsFromStat(info);
    std::vector<char> buffer(1U << 16U);
    while (true) {
        const ssize_t n = ::read(in.get(), buffer.data(), buffer.size());
        if (n < 0) {
            if (errno == EINTR) continue;
            return false;
        }
        if (n == 0) return true;
        chunk(buffer.data(), static_cast<std::size_t>(n));
    }
}

bool PinnedDir::copyIntoExistingEntry(const fs::path& source, std::string_view destName) const {
    if (!valid() || !isPlainChildName(destName)) return false;
    const std::string entryName(destName);
    const File out(::openat(static_cast<int>(m_handle), entryName.c_str(), O_WRONLY | O_TRUNC | O_NOFOLLOW | O_CLOEXEC));
    if (!out.valid()) return false;
    struct stat st {};
    if (::fstat(out.get(), &st) != 0 || !S_ISREG(st.st_mode)) return false;
    return copyInto(source, out.get());
}

bool PinnedDir::copyRegularEntryToFile(std::string_view srcName, const PinnedDir& destDir,
                                       std::string_view destName) const {
    if (!valid() || !destDir.valid() || !isPlainChildName(srcName) || !isPlainChildName(destName)) return false;
    const int dstFd = static_cast<int>(destDir.m_handle);
    const std::string dstLeaf(destName);
    const std::string tempName = "." + dstLeaf + "." + transport::randomHex32() + ".tmp";
    {
        const File out(::openat(dstFd, tempName.c_str(), O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0644));
        if (!out.valid()) return false;
        bool writeOk = true;
        const bool readOk = readRegularFileChunks(srcName, [&](const char* data, std::size_t count) {
            if (writeOk) writeOk = writeAll(out.get(), data, count);
        });
        if (!readOk || !writeOk || !fullSyncFd(out.get())) {
            (void)::unlinkat(dstFd, tempName.c_str(), 0);
            return false;
        }
    }
    if (::renameat(dstFd, tempName.c_str(), dstFd, dstLeaf.c_str()) != 0) {
        (void)::unlinkat(dstFd, tempName.c_str(), 0);
        return false;
    }
    return fullSyncFd(dstFd);
}

PlaceResult PinnedDir::copyFileExclusive(const fs::path& source, std::string_view destName,
                                         FileFacts* outFacts) const {
    if (!valid() || !isPlainChildName(destName)) return PlaceResult::Failed;
    const int dirFd = static_cast<int>(m_handle);
    const std::string leaf(destName);
    const std::string tempName = "." + leaf + "." + transport::randomHex32() + ".tmp";
    FileFacts stagedFacts{};
    {
        const File out(::openat(dirFd, tempName.c_str(), O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0644));
        if (!out.valid()) return PlaceResult::Failed;
        if (!copyInto(source, out.get())) {
            (void)::unlinkat(dirFd, tempName.c_str(), 0);
            return PlaceResult::Failed;
        }
        struct stat st {};
        if (::fstat(out.get(), &st) != 0 || !S_ISREG(st.st_mode)) {
            (void)::unlinkat(dirFd, tempName.c_str(), 0);
            return PlaceResult::Failed;
        }
        stagedFacts = factsFromStat(st);
    }

    const Renamed renamed = renameFromPinnedExclusive(*this, tempName, leaf, false);
    if (renamed == Renamed::Done) {
        if (outFacts != nullptr) *outFacts = stagedFacts;
        return fullSyncFd(dirFd) ? PlaceResult::Done : PlaceResult::SyncFailed;
    }
    (void)::unlinkat(dirFd, tempName.c_str(), 0);
    if (renamed == Renamed::Exists) return PlaceResult::Exists;
    if (renamed == Renamed::Refused) {
        // Fallback when filesystem does not support atomic exclusive rename: create leaf exclusively
        // under this pinned handle, copy bytes, sync file, then sync directory.
        const File out(::openat(dirFd, leaf.c_str(), O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0644));
        if (!out.valid()) return errno == EEXIST ? PlaceResult::Exists : PlaceResult::Failed;
        if (!copyInto(source, out.get())) {
            (void)::unlinkat(dirFd, leaf.c_str(), 0);
            return PlaceResult::Failed;
        }
        struct stat st {};
        if (::fstat(out.get(), &st) != 0 || !S_ISREG(st.st_mode)) {
            (void)::unlinkat(dirFd, leaf.c_str(), 0);
            return PlaceResult::Failed;
        }
        if (outFacts != nullptr) *outFacts = factsFromStat(st);
        return fullSyncFd(dirFd) ? PlaceResult::Done : PlaceResult::SyncFailed;
    }
    return PlaceResult::Failed;
}

PlaceResult PinnedDir::copyFileReplace(const fs::path& source, std::string_view destName,
                                       FileFacts* outFacts) const {
    if (!valid() || !isPlainChildName(destName)) return PlaceResult::Failed;
    const int dirFd = static_cast<int>(m_handle);
    const std::string leaf(destName);
    // Refuse replacing a symlink or directory at the leaf.
    struct stat existing {};
    if (::fstatat(dirFd, leaf.c_str(), &existing, AT_SYMLINK_NOFOLLOW) == 0) {
        if (!S_ISREG(existing.st_mode)) return PlaceResult::Failed;
    } else if (errno != ENOENT) {
        return PlaceResult::Failed;
    }

    const std::string tempName = "." + leaf + "." + transport::randomHex32() + ".tmp";
    FileFacts stagedFacts{};
    {
        const File out(::openat(dirFd, tempName.c_str(), O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0644));
        if (!out.valid()) return PlaceResult::Failed;
        if (!copyInto(source, out.get())) {
            (void)::unlinkat(dirFd, tempName.c_str(), 0);
            return PlaceResult::Failed;
        }
        struct stat st {};
        if (::fstat(out.get(), &st) != 0 || !S_ISREG(st.st_mode)) {
            (void)::unlinkat(dirFd, tempName.c_str(), 0);
            return PlaceResult::Failed;
        }
        stagedFacts = factsFromStat(st);
    }
    if (::renameat(dirFd, tempName.c_str(), dirFd, leaf.c_str()) != 0) {
        (void)::unlinkat(dirFd, tempName.c_str(), 0);
        return PlaceResult::Failed;
    }
    if (outFacts != nullptr) *outFacts = stagedFacts;
    return fullSyncFd(dirFd) ? PlaceResult::Done : PlaceResult::SyncFailed;
}

PlaceResult PinnedDir::moveFromPinnedReplace(const PinnedDir& srcDir, std::string_view srcName,
                                             std::string_view destName, bool* outCrossDevice) const {
    if (outCrossDevice != nullptr) *outCrossDevice = false;
    if (!valid() || !srcDir.valid() || !isPlainChildName(srcName) || !isPlainChildName(destName)) {
        return PlaceResult::Failed;
    }
    const int srcFd = static_cast<int>(srcDir.m_handle);
    const int dstFd = static_cast<int>(m_handle);
    const std::string srcLeaf(srcName);
    const std::string dstLeaf(destName);

    struct stat existing {};
    if (::fstatat(dstFd, dstLeaf.c_str(), &existing, AT_SYMLINK_NOFOLLOW) == 0) {
        if (!S_ISREG(existing.st_mode)) return PlaceResult::Failed;
    } else if (errno != ENOENT) {
        return PlaceResult::Failed;
    }

    if (::renameat(srcFd, srcLeaf.c_str(), dstFd, dstLeaf.c_str()) != 0) {
        if (errno == EXDEV && outCrossDevice != nullptr) *outCrossDevice = true;
        if (errno == ENOENT) {
            struct stat srcSt {};
            if (::fstatat(srcFd, srcLeaf.c_str(), &srcSt, AT_SYMLINK_NOFOLLOW) != 0 && errno == ENOENT) {
                return PlaceResult::Missing;
            }
        }
        return PlaceResult::Failed;
    }
    if (!fullSyncFd(dstFd)) return PlaceResult::SyncFailed;
    if (srcFd != dstFd && !fullSyncFd(srcFd)) return PlaceResult::SyncFailed;
    return PlaceResult::Done;
}

Renamed PinnedDir::renameFromPinnedExclusive(const PinnedDir& srcDir, std::string_view srcName,
                                             std::string_view destName, bool refuseForTest) const {
    if (refuseForTest) return Renamed::Refused;
    if (!valid() || !srcDir.valid() || !isPlainChildName(srcName) || !isPlainChildName(destName)) {
        return Renamed::Failed;
    }
    const int srcFd = static_cast<int>(srcDir.m_handle);
    const int dstFd = static_cast<int>(m_handle);
    const std::string srcLeaf(srcName);
    const std::string dstLeaf(destName);
#if defined(__APPLE__)
    const int result = ::renameatx_np(srcFd, srcLeaf.c_str(), dstFd, dstLeaf.c_str(), RENAME_EXCL);
#elif defined(__linux__) && defined(SYS_renameat2)
    const int result = static_cast<int>(
        ::syscall(SYS_renameat2, srcFd, srcLeaf.c_str(), dstFd, dstLeaf.c_str(), 1U /* RENAME_NOREPLACE */));
#else
    (void)srcFd;
    (void)dstFd;
    (void)srcLeaf;
    (void)dstLeaf;
    errno = ENOSYS;
    const int result = -1;
#endif
    if (result == 0) return Renamed::Done;
    if (errno == EEXIST) return Renamed::Exists;
    if (errno == EINVAL || errno == ENOTSUP || errno == ENOSYS) return Renamed::Refused;
    return Renamed::Failed;
}

bool PinnedDir::renameSubdirFromPinned(const PinnedDir& srcParent, std::string_view srcName,
                                       std::string_view destName) const {
    if (!valid() || !srcParent.valid() || !isPlainChildName(srcName) || !isPlainChildName(destName)) return false;
    const int srcFd = static_cast<int>(srcParent.m_handle);
    const int dstFd = static_cast<int>(m_handle);
    const std::string srcLeaf(srcName);
    const std::string dstLeaf(destName);
    struct stat st {};
    if (::fstatat(srcFd, srcLeaf.c_str(), &st, AT_SYMLINK_NOFOLLOW) != 0 || !S_ISDIR(st.st_mode)) return false;
    if (::renameat(srcFd, srcLeaf.c_str(), dstFd, dstLeaf.c_str()) != 0) return false;
    (void)fullSyncFd(dstFd);
    if (srcFd != dstFd) (void)fullSyncFd(srcFd);
    return true;
}

DisposeResult PinnedDir::unlinkIfIdentityMatches(std::string_view name, std::uint64_t device,
                                                 std::uint64_t inode,
                                                 std::string_view expectedSha256) const noexcept {
    if (!valid() || !isPlainChildName(name)) return DisposeResult::Failed;
    try {
        const int dirFd = static_cast<int>(m_handle);
        const std::string entryName(name);
        struct stat lst {};
        if (::fstatat(dirFd, entryName.c_str(), &lst, AT_SYMLINK_NOFOLLOW) != 0) {
            return (errno == ENOENT || errno == ENOTDIR) ? DisposeResult::Clean : DisposeResult::Failed;
        }
        if (!S_ISREG(lst.st_mode) ||
            static_cast<std::uint64_t>(lst.st_dev) != device ||
            static_cast<std::uint64_t>(lst.st_ino) != inode) {
            return DisposeResult::Divergent;
        }
        const File fd(::openat(dirFd, entryName.c_str(), O_RDONLY | O_NOFOLLOW | O_CLOEXEC));
        if (!fd.valid()) {
            return (errno == ENOENT || errno == ENOTDIR) ? DisposeResult::Clean : DisposeResult::Failed;
        }
        struct stat fst {};
        if (::fstat(fd.get(), &fst) != 0 || !S_ISREG(fst.st_mode) ||
            static_cast<std::uint64_t>(fst.st_dev) != device ||
            static_cast<std::uint64_t>(fst.st_ino) != inode) {
            return DisposeResult::Divergent;
        }
        if (::flock(fd.get(), LOCK_EX | LOCK_NB) != 0) {
            if (errno == EWOULDBLOCK || errno == EAGAIN) return DisposeResult::Busy;
        }
        if (!expectedSha256.empty()) {
            std::string content;
            if (fst.st_size > 0 && static_cast<std::uint64_t>(fst.st_size) < (64ULL << 20U)) {
                content.reserve(static_cast<std::size_t>(fst.st_size));
            }
            std::vector<char> buffer(1U << 16U);
            while (true) {
                const ssize_t n = ::read(fd.get(), buffer.data(), buffer.size());
                if (n < 0) {
                    if (errno == EINTR) continue;
                    return DisposeResult::Failed;
                }
                if (n == 0) break;
                content.append(buffer.data(), static_cast<std::size_t>(n));
            }
            if (wire::sha256Hex(content) != expectedSha256) return DisposeResult::Divergent;
            struct stat postFst {};
            struct stat postLst {};
            if (::fstat(fd.get(), &postFst) != 0 || ::fstatat(dirFd, entryName.c_str(), &postLst, AT_SYMLINK_NOFOLLOW) != 0) {
                return (errno == ENOENT) ? DisposeResult::Clean : DisposeResult::Failed;
            }
            if (static_cast<std::uint64_t>(postLst.st_dev) != device ||
                static_cast<std::uint64_t>(postLst.st_ino) != inode ||
                postFst.st_size != static_cast<off_t>(content.size())
#if defined(__APPLE__)
                || postFst.st_mtimespec.tv_sec != fst.st_mtimespec.tv_sec ||
                postFst.st_mtimespec.tv_nsec != fst.st_mtimespec.tv_nsec
#else
                || postFst.st_mtim.tv_sec != fst.st_mtim.tv_sec ||
                postFst.st_mtim.tv_nsec != fst.st_mtim.tv_nsec
#endif
            ) {
                return DisposeResult::Divergent;
            }
        }
        if (::unlinkat(dirFd, entryName.c_str(), 0) != 0 && errno != ENOENT) return DisposeResult::Failed;
        if (!fullSyncFd(dirFd)) return DisposeResult::Failed;
        return DisposeResult::Clean;
    } catch (...) {
        return DisposeResult::Failed;
    }
}

std::optional<std::vector<std::string>> PinnedDir::listEntryNames() const {
    if (!valid()) return std::nullopt;
    const int dupFd = ::dup(static_cast<int>(m_handle));
    if (dupFd < 0) return std::nullopt;
    DIR* rawDir = ::fdopendir(dupFd);
    if (rawDir == nullptr) {
        (void)::close(dupFd);
        return std::nullopt;
    }
    const std::unique_ptr<DIR, int (*)(DIR*)> dir(rawDir, &::closedir);
    ::rewinddir(dir.get());
    std::vector<std::string> names;
    while (true) {
        errno = 0;
        const dirent* entry = ::readdir(dir.get());
        if (entry == nullptr) {
            if (errno != 0) return std::nullopt;
            break;
        }
        const std::string_view name(entry->d_name);
        if (name == "." || name == "..") continue;
        names.emplace_back(name);
    }
    return names;
}

std::optional<std::string> PinnedDir::readRegularFile(std::string_view name, std::size_t maxBytes) const {
    if (!valid() || !isPlainChildName(name)) return std::nullopt;
    const std::string fileName(name);
    const File in(::openat(static_cast<int>(m_handle), fileName.c_str(), O_RDONLY | O_NOFOLLOW | O_CLOEXEC));
    if (!in.valid()) return std::nullopt;
    struct stat info {};
    if (::fstat(in.get(), &info) != 0 || !S_ISREG(info.st_mode)) return std::nullopt;
    if (info.st_size < 0 || static_cast<std::uint64_t>(info.st_size) > maxBytes) return std::nullopt;
    std::string content;
    if (info.st_size > 0 && static_cast<std::uint64_t>(info.st_size) < (64ULL << 20U)) {
        content.reserve(static_cast<std::size_t>(info.st_size));
    }
    std::vector<char> buffer(1U << 16U);
    while (true) {
        const ssize_t n = ::read(in.get(), buffer.data(), buffer.size());
        if (n < 0) {
            if (errno == EINTR) continue;
            return std::nullopt;
        }
        if (n == 0) break;
        if (static_cast<std::size_t>(n) > maxBytes - content.size()) return std::nullopt;
        content.append(buffer.data(), static_cast<std::size_t>(n));
    }
    return content;
}

bool PinnedDir::unlinkEntry(std::string_view name) const noexcept {
    if (!valid() || !isPlainChildName(name)) return false;
    try {
        const std::string entryName(name);
        struct stat st {};
        if (::fstatat(static_cast<int>(m_handle), entryName.c_str(), &st, AT_SYMLINK_NOFOLLOW) != 0) {
            return errno == ENOENT;
        }
        if (S_ISDIR(st.st_mode)) return false;
        return ::unlinkat(static_cast<int>(m_handle), entryName.c_str(), 0) == 0 || errno == ENOENT;
    } catch (...) {
        return false;
    }
}

bool PinnedDir::removeEmptyChildDir(std::string_view name) const noexcept {
    if (!valid() || !isPlainChildName(name)) return false;
    try {
        const int dirFd = static_cast<int>(m_handle);
        const std::string childName(name);
        struct stat st {};
        if (::fstatat(dirFd, childName.c_str(), &st, AT_SYMLINK_NOFOLLOW) != 0) {
            return errno == ENOENT;
        }
        if (!S_ISDIR(st.st_mode)) return false;
        if (::unlinkat(dirFd, childName.c_str(), AT_REMOVEDIR) == 0 || errno == ENOENT) {
            (void)fullSyncFd(dirFd);
            return true;
        }
        return false;
    } catch (...) {
        return false;
    }
}

bool PinnedDir::unlinkRelativeNoFollow(const fs::path& relative) const {
    if (!valid()) return false;
    const auto parts = splitSafeRelative(relative);
    if (!parts) return false;
    const PinnedDir* cur = this;
    std::optional<PinnedDir> owned;
    for (std::size_t i = 0; i + 1 < parts->size(); ++i) {
        auto next = cur->openChildDir((*parts)[i]);
        if (!next) return false;
        owned = std::move(next);
        cur = &(*owned);
    }
    return cur->unlinkEntry(parts->back());
}

bool PinnedDir::writeRelativeDurable(const fs::path& relative, std::string_view data) const {
    if (!valid()) return false;
    const auto parts = splitSafeRelative(relative);
    if (!parts) return false;
    const PinnedDir* cur = this;
    std::optional<PinnedDir> owned;
    for (std::size_t i = 0; i + 1 < parts->size(); ++i) {
        auto next = cur->openChildDir((*parts)[i]);
        if (!next) return false;
        owned = std::move(next);
        cur = &(*owned);
    }
    const int dirFd = static_cast<int>(cur->m_handle);
    const std::string& leaf = parts->back();
    const std::string tempName = "." + leaf + "." + transport::randomHex32() + ".tmp";
    {
        const File out(::openat(dirFd, tempName.c_str(), O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0644));
        if (!out.valid()) return false;
        if (!writeAll(out.get(), data.data(), data.size()) || !fullSyncFd(out.get())) {
            (void)::unlinkat(dirFd, tempName.c_str(), 0);
            return false;
        }
    }
    if (::renameat(dirFd, tempName.c_str(), dirFd, leaf.c_str()) != 0) {
        (void)::unlinkat(dirFd, tempName.c_str(), 0);
        return false;
    }
    return fullSyncFd(dirFd);
}

bool hasNoSymlinkAncestor(const fs::path& folder) {
    return openDirNoFollow(folder).valid();
}

bool removeChildDirNoFollow(const fs::path& folder, std::string_view childName) {
    if (childName.empty() || childName == "." || childName == ".." || childName.find('/') != std::string_view::npos) {
        return false;
    }
    const File parent = openDirNoFollow(folder);
    if (!parent.valid()) return false;
    const std::string name(childName);
    {
        File child(::openat(parent.get(), name.c_str(), O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC));
        if (!child.valid()) {
            return errno == ENOENT;
        }
        if (!removeOpenedSubtree(child.get())) return false;
    }
    return ::unlinkat(parent.get(), name.c_str(), AT_REMOVEDIR) == 0 || errno == ENOENT;
}

bool writableDirectory(const fs::path& path) { return ::access(path.c_str(), W_OK) == 0; }

fs::path userHome() {
    // os.homedir() of Node: HOME, then the user database.
    // NOLINTNEXTLINE(concurrency-mt-unsafe): the daemon never changes its environment
    if (const char* home = std::getenv("HOME"); home != nullptr && *home != '\0') return home;
    std::vector<char> buffer(16384);
    passwd entry{};
    passwd* found = nullptr;
    if (::getpwuid_r(::getuid(), &entry, buffer.data(), buffer.size(), &found) == 0 && found != nullptr && found->pw_dir != nullptr) {
        return found->pw_dir;
    }
    return {};
}

std::string lastError() {
    // NOLINTNEXTLINE(concurrency-mt-unsafe): the text is copied at once
    return std::strerror(errno);
}

} // namespace nodetool::daemon::server::gapfiles

#endif
