#include "gap_files.h"

#include "nodetool/daemon/transport.h"

#if !defined(_WIN32)

#include <cerrno>
#include <cstdlib>
#include <cstring>
#include <utility>
#include <vector>

#include <fcntl.h>
#include <pwd.h>
#include <sys/stat.h>
#include <unistd.h>
#if defined(__APPLE__)
#include <sys/clonefile.h>
#elif defined(__linux__)
#include <sys/syscall.h>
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
    ~File() {
        if (m_fd >= 0) (void)::close(m_fd);
    }
    int get() const noexcept { return m_fd; }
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

// Every byte of `from` into the open `to`, then a sync.
bool copyInto(const fs::path& from, int to) {
    // A failed write ends the copy as a failure: the target is never reported whole.
    bool written = true;
    const bool read = readChunks(from, [to, &written](const char* data, std::size_t size) {
        if (written) written = writeAll(to, data, size);
    });
    return read && written && ::fsync(to) == 0;
}

} // namespace

std::optional<FileFacts> factsOf(const fs::path& path) {
    struct stat info {};
    if (::lstat(path.c_str(), &info) != 0) return std::nullopt;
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

bool copyBytes(const fs::path& from, const fs::path& to) {
    const File out(::open(to.c_str(), O_WRONLY | O_TRUNC | O_CLOEXEC));
    return out.valid() && copyInto(from, out.get());
}

bool fillFrom(const fs::path& source, const fs::path& staging) {
#if defined(__APPLE__)
    (void)::unlink(staging.c_str());
    if (::clonefile(source.c_str(), staging.c_str(), 0) == 0) return ::chmod(staging.c_str(), 0644) == 0;
#endif
    const File out(::open(staging.c_str(), O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC, 0644));
    return out.valid() && copyInto(source, out.get());
}

bool writeFileAtomic(const fs::path& path, const std::string& text) {
    // A new file under a name nobody can predict: a link at the name is never
    // followed, and the rename replaces a link at `path` itself.
    const fs::path temp = path.string() + "." + transport::randomHex32() + ".tmp";
    {
        const File file(::open(temp.c_str(), O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0644));
        if (!file.valid()) return false;
        if (!writeAll(file.get(), text.data(), text.size()) || ::fsync(file.get()) != 0) {
            (void)::unlink(temp.c_str());
            return false;
        }
    }
    if (::rename(temp.c_str(), path.c_str()) == 0) return true;
    (void)::unlink(temp.c_str());
    return false;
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
