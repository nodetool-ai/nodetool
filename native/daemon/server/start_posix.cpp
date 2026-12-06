#include "start.h"

#include <array>
#include <cerrno>
#include <charconv>
#include <sstream>

#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>

// The POSIX half of start.h: the inherited status descriptor and daemon.json.
namespace nodetool::daemon::server {
namespace fs = std::filesystem;
using Json = nlohmann::json;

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
