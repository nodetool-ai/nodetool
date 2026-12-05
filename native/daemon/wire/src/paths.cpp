#include "nodetool/daemon/wire/paths.h"

#include "json_read.h"
#include "sha256.h"

#include <cerrno>
#include <cstdlib>
#include <string>
#include <system_error>

#if !defined(_WIN32)
#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>
#endif

namespace nodetool::daemon::wire {
namespace fs = std::filesystem;
using namespace detail;

namespace {

Error systemError(Errc code, const std::string& what, int err) {
    return Error{code, what + ": " + std::generic_category().message(err), {}};
}

char asciiLower(char c) noexcept { return c >= 'A' && c <= 'Z' ? static_cast<char>(c - 'A' + 'a') : c; }

#if !defined(_WIN32)
// Owns one file descriptor. One owning thread.
class Fd {
public:
    explicit Fd(int fd) noexcept : m_fd(fd) {}
    Fd(const Fd&) = delete;
    Fd& operator=(const Fd&) = delete;
    ~Fd() { if (m_fd >= 0) ::close(m_fd); }
    int get() const noexcept { return m_fd; }
private:
    int m_fd;
};
#endif

} // namespace

Result<FolderIdentity> readFolderIdentity(const fs::path& dbDir) {
#if defined(_WIN32)
    (void)dbDir;
    return Error{Errc::Unsupported, "folder identity on Windows ships in S2", {}};
#else
    std::error_code ec;
    fs::create_directories(dbDir, ec);
    if (ec) return Error{Errc::Invalid, "cannot create " + dbDir.string() + ": " + ec.message(), {}};
    Fd fd(::open(dbDir.c_str(), O_RDONLY | O_DIRECTORY | O_CLOEXEC));
    if (fd.get() < 0) return systemError(Errc::Invalid, "cannot open " + dbDir.string(), errno);
    struct stat st {};
    if (::fstat(fd.get(), &st) != 0) return systemError(Errc::Invalid, "cannot stat " + dbDir.string(), errno);
    if (!S_ISDIR(st.st_mode)) return Error{Errc::Invalid, dbDir.string() + " is not a directory", {}};
    return FolderIdentity{static_cast<std::uint64_t>(st.st_dev), static_cast<std::uint64_t>(st.st_ino)};
#endif
}

std::string endpointKey(FolderIdentity identity, std::string_view windowsSid) {
    std::string text;
    if (!windowsSid.empty()) {
        text.append(windowsSid);
        text.push_back('\n');
    }
    text += std::to_string(identity.volume);
    text.push_back('\n');
    text += std::to_string(identity.file);
    const auto digest = detail::sha256(text);
    static constexpr char kHex[] = "0123456789abcdef";
    std::string key;
    key.reserve(16);
    for (std::size_t i = 0; i < 8; ++i) {
        key.push_back(kHex[digest[i] >> 4U]);
        key.push_back(kHex[digest[i] & 0x0FU]);
    }
    return key;
}

Result<fs::path> runtimeDir() {
#if defined(_WIN32)
    return Error{Errc::Unsupported, "Windows uses a named pipe, not a runtime folder", {}};
#elif defined(__APPLE__)
    const std::size_t size = ::confstr(_CS_DARWIN_USER_TEMP_DIR, nullptr, 0);
    if (size == 0) return systemError(Errc::Internal, "confstr(_CS_DARWIN_USER_TEMP_DIR)", errno);
    std::string buffer(size, '\0');
    if (::confstr(_CS_DARWIN_USER_TEMP_DIR, buffer.data(), buffer.size()) == 0) {
        return systemError(Errc::Internal, "confstr(_CS_DARWIN_USER_TEMP_DIR)", errno);
    }
    buffer.resize(size - 1);
    return fs::path(buffer);
#else
    if (const char* xdg = std::getenv("XDG_RUNTIME_DIR"); xdg && *xdg) return fs::path(xdg);
    return fs::path("/tmp") / ("nodetool-" + std::to_string(::getuid()));
#endif
}

fs::path endpointDir(const fs::path& runtime) { return runtime / kEndpointFolderName; }

Result<fs::path> socketPath(const fs::path& runtime, std::string_view key) {
    auto path = endpointDir(runtime) / (std::string(key) + ".sock");
    if (path.native().size() > kMaxSocketPathBytes) {
        return Error{Errc::Invalid, "socket path does not fit sun_path: " + path.string(), {}};
    }
    return path;
}

std::string pipeName(std::string_view key) { return std::string(R"(\\.\pipe\nodetool-daemon-)") + std::string(key); }

fs::path writerLockPath(const fs::path& dbDir) { return dbDir / kWriterLockFileName; }
fs::path daemonRecordPath(const fs::path& dbDir) { return dbDir / kDaemonRecordFileName; }
fs::path daemonLogPath(const fs::path& dbDir) { return dbDir / "logs" / "daemon.log"; }

Result<CaseRule> caseRuleFor(const fs::path& folder) {
#if defined(_WIN32)
    (void)folder;
    return CaseRule::Fold;
#elif defined(__APPLE__)
    errno = 0;
    const long sensitive = ::pathconf(folder.c_str(), _PC_CASE_SENSITIVE);
    if (sensitive < 0 && errno != 0) return systemError(Errc::Invalid, "pathconf " + folder.string(), errno);
    return sensitive == 0 ? CaseRule::Fold : CaseRule::Exact;
#else
    (void)folder;
    return CaseRule::Exact;
#endif
}

bool sameFileName(std::string_view a, std::string_view b, CaseRule rule) noexcept {
    if (a.size() != b.size()) return false;
    if (rule == CaseRule::Exact) return a == b;
    for (std::size_t i = 0; i < a.size(); ++i) if (asciiLower(a[i]) != asciiLower(b[i])) return false;
    return true;
}

bool sameDatabase(FolderIdentity folderA, std::string_view nameA, FolderIdentity folderB,
                  std::string_view nameB, CaseRule rule) noexcept {
    return folderA == folderB && sameFileName(nameA, nameB, rule);
}

nlohmann::json toJson(const DaemonRecord& v) {
    return {{"record", v.record}, {"pid", v.pid}, {"startedAtMs", v.startedAtMs}, {"instanceId", v.instanceId},
            {"endpoint", v.endpoint}, {"protocol", {{"min", v.protocol.min}, {"max", v.protocol.max}}},
            {"daemonVersion", v.daemonVersion}, {"dataDir", v.dataDir}, {"database", v.database}};
}

Result<DaemonRecord> parseDaemonRecord(const nlohmann::json& j) {
    return guarded([&] {
        object(j, "daemon record");
        DaemonRecord v;
        v.record = u32(require(j, "record"), "record");
        if (v.record != 1) fail("record", "unknown record version");
        v.pid = i64(require(j, "pid"), "pid");
        v.startedAtMs = i64(require(j, "startedAtMs"), "startedAtMs");
        v.instanceId = str(require(j, "instanceId"), "instanceId");
        v.endpoint = str(require(j, "endpoint"), "endpoint");
        const json& p = object(require(j, "protocol"), "protocol");
        v.protocol = {u32(require(p, "min"), "protocol.min"), u32(require(p, "max"), "protocol.max")};
        v.daemonVersion = str(require(j, "daemonVersion"), "daemonVersion");
        v.dataDir = str(require(j, "dataDir"), "dataDir");
        v.database = str(require(j, "database"), "database");
        return v;
    });
}

} // namespace nodetool::daemon::wire
