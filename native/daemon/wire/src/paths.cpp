#include "nodetool/daemon/wire/paths.h"

#include "json_read.h"
#include "paths_win.h"
#include "sha256.h"

#include <cerrno>
#include <cstdlib>
#include <memory>
#include <string>
#include <system_error>

#if defined(__APPLE__)
#include <CoreFoundation/CoreFoundation.h>
#endif
#if !defined(_WIN32)
#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>
#endif

namespace nodetool::daemon::wire {
namespace fs = std::filesystem;
using namespace detail;

namespace {

#if !defined(_WIN32)
Error systemError(Errc code, const std::string& what, int err) {
    return Error{code, what + ": " + std::generic_category().message(err), {}};
}
#endif

#if defined(__APPLE__)
// Owns one CoreFoundation string. One owning thread.
struct CfStringRelease {
    void operator()(CFStringRef text) const noexcept { CFRelease(text); }
};
using CfString = std::unique_ptr<const __CFString, CfStringRelease>;

CfString cfString(std::string_view text) noexcept {
    // NOLINTNEXTLINE(cppcoreguidelines-pro-type-reinterpret-cast): UTF-8 bytes for CoreFoundation
    return CfString(CFStringCreateWithBytes(kCFAllocatorDefault, reinterpret_cast<const UInt8*>(text.data()),
                                            static_cast<CFIndex>(text.size()), kCFStringEncodingUTF8, 0U));
}
#elif !defined(_WIN32)
// One code point of UTF-8 text from `at`, which it advances. An ill-formed
// sequence gives its first byte above the Unicode range, so two different
// byte strings never compare equal through it.
char32_t nextCodePoint(std::string_view text, std::size_t& at) noexcept {
    const auto byte = [&](std::size_t i) { return static_cast<unsigned char>(text[i]); };
    const unsigned char lead = byte(at);
    std::size_t length = lead < 0x80U ? 1 : (lead >> 5U) == 0x6U ? 2 : (lead >> 4U) == 0xEU ? 3 : (lead >> 3U) == 0x1EU ? 4 : 0;
    if (length == 0 || at + length > text.size()) return 0x110000U + text[at++];
    char32_t value = length == 1 ? lead : lead & (0xFFU >> (length + 1));
    for (std::size_t i = 1; i < length; ++i) {
        if ((byte(at + i) & 0xC0U) != 0x80U) return 0x110000U + text[at++];
        value = (value << 6U) | (byte(at + i) & 0x3FU);
    }
    at += length;
    return value;
}

// Simple case fold of the Latin, Greek and Cyrillic blocks.
char32_t foldCodePoint(char32_t c) noexcept {
    if (c >= U'A' && c <= U'Z') return c + 0x20;
    if ((c >= 0xC0 && c <= 0xDE && c != 0xD7) || (c >= 0x391 && c <= 0x3A9 && c != 0x3A2) || (c >= 0x410 && c <= 0x42F)) return c + 0x20;
    if (c >= 0x400 && c <= 0x40F) return c + 0x50;
    if ((c >= 0x100 && c <= 0x137) || (c >= 0x14A && c <= 0x177) || (c >= 0x460 && c <= 0x481) || (c >= 0x48A && c <= 0x4BF)) return c | 1U;
    if ((c >= 0x139 && c <= 0x148) || (c >= 0x179 && c <= 0x17E)) return (c & 1U) != 0 ? c + 1 : c;
    return c;
}
#endif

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
    return detail::readFolderIdentityWin(dbDir);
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

std::optional<FolderIdentity> existingFolderIdentity(const fs::path& dir) noexcept {
#if defined(_WIN32)
    return detail::existingFolderIdentityWin(dir);
#else
    struct stat st {};
    if (::stat(dir.c_str(), &st) != 0 || !S_ISDIR(st.st_mode)) return std::nullopt;
    return FolderIdentity{static_cast<std::uint64_t>(st.st_dev), static_cast<std::uint64_t>(st.st_ino)};
#endif
}

Result<std::string> currentUserSid() {
#if defined(_WIN32)
    return detail::currentUserSidWin();
#else
    return std::string();
#endif
}

std::string envUtf8(const char* name) {
#if defined(_WIN32)
    return detail::envUtf8Win(name);
#else
    // NOLINTNEXTLINE(concurrency-mt-unsafe): the caller rules out a change of the environment
    const char* value = std::getenv(name);
    return value != nullptr ? std::string(value) : std::string();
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

std::string sha256Hex(std::string_view bytes) {
    const auto digest = detail::sha256(bytes);
    static constexpr char kHex[] = "0123456789abcdef";
    std::string out;
    out.reserve(digest.size() * 2);
    for (const std::uint8_t byte : digest) {
        out.push_back(kHex[byte >> 4U]);
        out.push_back(kHex[byte & 0x0FU]);
    }
    return out;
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

Result<fs::path> userRuntimeDir() {
#if defined(_WIN32)
    return detail::userRuntimeDirWin();
#else
    auto runtime = runtimeDir();
    if (!runtime) return runtime.error();
    return endpointDir(runtime.value());
#endif
}

Result<fs::path> resolveUserRuntimeDir(const fs::path& knownFolder, const fs::path& fallbackLocalAppData) {
    if (!knownFolder.empty()) return endpointDir(knownFolder);
    if (!fallbackLocalAppData.empty()) return endpointDir(fallbackLocalAppData);
    return Error{Errc::Internal, "the local application data folder is unknown", {}};
}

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
    if (rule == CaseRule::Exact) return a == b;
    if (a == b) return true;
#if defined(__APPLE__)
    // The system's Unicode case fold, as the volume applies it. Text that is
    // not UTF-8 has no fold and compares by its bytes, which differ here.
    const CfString left = cfString(a);
    const CfString right = cfString(b);
    if (!left || !right) return false;
    return CFStringCompare(left.get(), right.get(), kCFCompareCaseInsensitive) == kCFCompareEqualTo;
#elif defined(_WIN32)
    return detail::sameFileNameFoldWin(a, b);
#else
    std::size_t i = 0;
    std::size_t j = 0;
    while (i < a.size() && j < b.size()) {
        if (foldCodePoint(nextCodePoint(a, i)) != foldCodePoint(nextCodePoint(b, j))) return false;
    }
    return i == a.size() && j == b.size();
#endif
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
