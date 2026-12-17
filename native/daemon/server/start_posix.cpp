#include "start.h"

#include <array>
#include <cerrno>
#include <charconv>
#include <memory>
#include <sstream>
#include <string_view>
#include <vector>

#include <dirent.h>
#include <fcntl.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <unistd.h>

// The POSIX half of start.h: the inherited descriptors and daemon.json.
namespace nodetool::daemon::server {
namespace fs = std::filesystem;
using Json = nlohmann::json;

namespace {

#if defined(__linux__)
constexpr bool kLinux = true;
#else
constexpr bool kLinux = false;
#endif

struct DirClose {
    void operator()(DIR* dir) const noexcept { (void)::closedir(dir); }
};

} // namespace

// The Linux branch also compiles on macOS, where it never runs.
void closeInheritedDescriptors(int keep) noexcept {
    if constexpr (kLinux) {
        // close_range(2) of [first, last]. False when the kernel or its headers lack it.
        const auto closeRange = [](unsigned first, unsigned last) noexcept {
            if (first > last) return true;
#if defined(SYS_close_range)
            return ::syscall(SYS_close_range, first, last, 0U) == 0;
#else
            return false;
#endif
        };
        const unsigned kept = keep > 2 ? static_cast<unsigned>(keep) : 0U;
        const unsigned last = ~0U;
        if (kept == 0U ? closeRange(3U, last) : (closeRange(3U, kept - 1U) && closeRange(kept + 1U, last))) return;
        // A kernel before 5.9: close what /proc/self/fd lists. The list is
        // complete before the first close, so the folder reads no closed entry.
        try {
            std::vector<int> open;
            {
                const std::unique_ptr<DIR, DirClose> dir(::opendir("/proc/self/fd"));
                if (!dir) return;
                const int own = ::dirfd(dir.get());
                while (const dirent* entry = ::readdir(dir.get())) {
                    const std::string_view name(static_cast<const char*>(entry->d_name));
                    int fd = -1;
                    const auto [end, ec] = std::from_chars(name.data(), name.data() + name.size(), fd);
                    if (ec == std::errc() && end == name.data() + name.size() && fd > 2 && fd != keep && fd != own) open.push_back(fd);
                }
            }
            for (const int fd : open) (void)::close(fd);
        } catch (...) {  // NOLINT(bugprone-empty-catch): with no memory for the list, the descriptors stay open
        }
    }
}

Result<int> openStatusChannel(const std::string& value) {
    int fd = -1;
    const auto [end, ec] = std::from_chars(value.data(), value.data() + value.size(), fd);
    if (ec != std::errc() || end != value.data() + value.size() || fd < 0) {
        return Error{Errc::Invalid, "--status needs a number, not " + value, {}};
    }
    return fd;
}

Result<void> writeDaemonRecord(const fs::path& dbDir, const wire::DaemonRecord& record) {
    const fs::path target = wire::daemonRecordPath(dbDir);
    const fs::path temporary = dbDir / ("daemon.json." + std::to_string(::getpid()) + ".tmp");
    const std::string text = wire::toJson(record).dump(2) + "\n";
    transport::Fd fd(::open(temporary.c_str(), O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC | O_NOFOLLOW, 0600));
    if (!fd.valid()) return Error{Errc::Internal, "cannot write " + temporary.string(), {}};
    if (auto written = transport::writeAllFile(fd.get(), text); !written) return written.error();
    fd.reset();
    if (::rename(temporary.c_str(), target.c_str()) != 0) {
        (void)::unlink(temporary.c_str());
        return Error{Errc::Internal, "cannot replace " + target.string(), {}};
    }
    return {};
}

Result<wire::DaemonRecord> readDaemonRecord(const fs::path& dbDir) {
    const fs::path target = wire::daemonRecordPath(dbDir);
    const transport::Fd fd(::open(target.c_str(), O_RDONLY | O_CLOEXEC | O_NOFOLLOW));
    if (!fd.valid()) return Error{Errc::NotFound, "no daemon record in " + dbDir.string(), {}};
    struct stat st {};
    if (::fstat(fd.get(), &st) != 0 || !S_ISREG(st.st_mode)) return Error{Errc::Invalid, target.string() + " is not a file", {}};
    if (st.st_uid != ::getuid()) return Error{Errc::Unauthorized, target.string() + " has another owner", "record_owner"};
    std::string text;
    std::array<char, 4096> buffer{};
    while (true) {
        const ssize_t n = ::read(fd.get(), buffer.data(), buffer.size());
        if (n < 0 && errno == EINTR) continue;
        if (n <= 0) break;
        text.append(buffer.data(), static_cast<std::size_t>(n));
    }
    const Json parsed = Json::parse(text, nullptr, false);
    if (parsed.is_discarded()) return Error{Errc::Invalid, target.string() + " is not JSON", {}};
    return wire::parseDaemonRecord(parsed);
}

} // namespace nodetool::daemon::server
