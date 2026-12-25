#include "launch.h"

#include "nodetool/daemon/transport.h"

#include <array>
#include <cerrno>
#include <string_view>

#if defined(__APPLE__)
#include <crt_externs.h>
#endif
#include <fcntl.h>
#include <poll.h>
#include <sys/wait.h>
#include <unistd.h>

#if !defined(__APPLE__)
extern char** environ;
#endif

namespace nodetool::daemon::detail {
namespace fs = std::filesystem;
using Clock = std::chrono::steady_clock;
using Json = nlohmann::json;

namespace {

constexpr char asciiUpper(char c) noexcept {
    return (c >= 'a' && c <= 'z') ? static_cast<char>(c - 'a' + 'A') : c;
}

bool equalsIgnoreCaseAscii(std::string_view a, std::string_view b) noexcept {
    if (a.size() != b.size()) return false;
    for (std::size_t i = 0; i < a.size(); ++i) {
        if (asciiUpper(a[i]) != asciiUpper(b[i])) return false;
    }
    return true;
}

bool startsWithIgnoreCaseAscii(std::string_view text, std::string_view prefix) noexcept {
    if (text.size() < prefix.size()) return false;
    for (std::size_t i = 0; i < prefix.size(); ++i) {
        if (asciiUpper(text[i]) != asciiUpper(prefix[i])) return false;
    }
    return true;
}

constexpr bool isAsciiSpace(char c) noexcept {
    return c == ' ' || c == '\t' || c == '\r' || c == '\n' || c == '\v' || c == '\f';
}

std::string_view trimAscii(std::string_view value) noexcept {
    while (!value.empty() && isAsciiSpace(value.front())) value.remove_prefix(1);
    while (!value.empty() && isAsciiSpace(value.back())) value.remove_suffix(1);
    return value;
}

bool hasSurroundingAsciiWhitespace(std::string_view value) noexcept {
    return !value.empty() && (isAsciiSpace(value.front()) || isAsciiSpace(value.back()));
}

// Unified production cold-start daemon environment contract (D3 / F16 / ASTRA-10),
// matching `DAEMON_COLD_START_ENV_KEYS` in `@nodetool-ai/native-services/process`.
constexpr auto kAllowedDaemonEnvVars = std::to_array<std::string_view>({
    // Core OS, user directories, locale, and desktop keyring session
    "PATH",
    "HOME",
    "USER",
    "LOGNAME",
    "SHELL",
    "TMPDIR",
    "TMP",
    "TEMP",
    "LANG",
    "LANGUAGE",
    "LC_ALL",
    "LC_CTYPE",
    "TZ",
    "XDG_RUNTIME_DIR",
    "XDG_DATA_HOME",
    "XDG_CONFIG_HOME",
    "XDG_CACHE_HOME",
    "XDG_STATE_HOME",
    "DBUS_SESSION_BUS_ADDRESS",
    "DISPLAY",
    "WAYLAND_DISPLAY",
    "XAUTHORITY",
    // TLS certificates, proxy settings, terminal and macOS locale hints
    "SSL_CERT_FILE",
    "SSL_CERT_DIR",
    "NODE_EXTRA_CA_CERTS",
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "NO_PROXY",
    "ALL_PROXY",
    "http_proxy",
    "https_proxy",
    "no_proxy",
    "all_proxy",
    "NO_COLOR",
    "__CF_USER_TEXT_ENCODING",
    // Windows cross-platform compatibility names
    "SYSTEMROOT",
    "SystemRoot",
    "WINDIR",
    "ComSpec",
    "COMSPEC",
    "PATHEXT",
    "USERPROFILE",
    "APPDATA",
    "LOCALAPPDATA",
    "PROGRAMDATA",
    "ProgramFiles",
    "ProgramFiles(x86)",
    "COMMONPROGRAMFILES",
    "COMMONPROGRAMFILES(X86)",
    "ALLUSERSPROFILE",
    "PUBLIC",
    "NUMBER_OF_PROCESSORS",
    "OS",
    "COMPUTERNAME",
    "USERNAME",
    "USERDOMAIN",
    "USERDOMAIN_ROAMINGPROFILE",
    "PROCESSOR_ARCHITECTURE",
    "HOMEDRIVE",
    "HOMEPATH",
    "SYSTEMDRIVE",
    // NodeTool daemon and durable runtime settings
    "SECRETS_MASTER_KEY",
    "NODETOOL_DATA_DIR",
    "NODETOOL_WORKSPACES_DIR",
    "PROJECTS_DIR",
    "VECTORSTORE_DB_PATH",
    "ASSET_FOLDER",
    "STORAGE_PATH",
    "NODETOOL_DISABLE_TRIGGERS",
    "NODETOOL_LOG_LEVEL",
    "ELECTRON_RUN_AS_NODE",
    // Validated absolute runtime path overrides (checked by kAbsolutePathDaemonEnvVars)
    "NODETOOL_SCHEDULER_PATH",
    "NODETOOL_GRAPH_RUNNER_PATH",
    "NODETOOL_GRAPH_RUNNER",
    "NODETOOL_GUEST_BUNDLE",
    "NODETOOL_DAEMON_PATH",
    "NODETOOL_NODE",
    "NT_SIDECAR_SCRIPT",
    "NT_BUNDLED_BACKEND_DIR",
    "NODETOOL_FFMPEG_PATH",
});

constexpr std::array<std::string_view, 1> kAllowedDaemonEnvPrefixes{
    "LC_",
};

// Runtime executable and asset path overrides requiring validated absolute paths
// (matching `DAEMON_ABSOLUTE_PATH_ENV_KEYS` in `@nodetool-ai/native-services/process`).
constexpr auto kAbsolutePathDaemonEnvVars = std::to_array<std::string_view>({
    "NODETOOL_SCHEDULER_PATH",
    "NODETOOL_GRAPH_RUNNER_PATH",
    "NODETOOL_GRAPH_RUNNER",
    "NODETOOL_GUEST_BUNDLE",
    "NODETOOL_DAEMON_PATH",
    "NODETOOL_NODE",
    "NT_SIDECAR_SCRIPT",
    "NT_BUNDLED_BACKEND_DIR",
    "NODETOOL_FFMPEG_PATH",
});

// Dev, dynamic loader, sanitizer, and test-hook variables gated strictly behind
// `NODETOOL_DAEMON_ALLOW_DEV_ENV=1` (matching `DAEMON_DEV_LOADER_ENV_KEYS`).
constexpr auto kDevLoaderDaemonEnvVars = std::to_array<std::string_view>({
    "LD_LIBRARY_PATH",
    "DYLD_LIBRARY_PATH",
    "DYLD_FALLBACK_LIBRARY_PATH",
    "ASAN_OPTIONS",
    "UBSAN_OPTIONS",
    "LSAN_OPTIONS",
    "TSAN_OPTIONS",
    "MSAN_OPTIONS",
    "ASAN_SYMBOLIZER_PATH",
    "LLVM_SYMBOLIZER_PATH",
    "NODETOOL_DAEMON_CRASH_RECOVERY_MARKER",
});

constexpr std::array<std::string_view, 1> kDevLoaderDaemonEnvPrefixes{
    "NODETOOL_DAEMON_TEST_",
};

bool isAbsolutePathEnvKey(std::string_view key) noexcept {
    for (const std::string_view name : kAbsolutePathDaemonEnvVars) {
        if (equalsIgnoreCaseAscii(key, name)) return true;
    }
    return false;
}

bool isDevLoaderEnvKey(std::string_view key) noexcept {
    for (const std::string_view name : kDevLoaderDaemonEnvVars) {
        if (equalsIgnoreCaseAscii(key, name)) return true;
    }
    for (const std::string_view prefix : kDevLoaderDaemonEnvPrefixes) {
        if (startsWithIgnoreCaseAscii(key, prefix)) return true;
    }
    return false;
}

// Rejects empty values, NUL bytes, leading/trailing whitespace (ASTRA2-18), and
// non-absolute paths so validation and forwarded values never diverge.
bool isValidAbsolutePosixPath(std::string_view value) noexcept {
    if (value.empty() || hasSurroundingAsciiWhitespace(value) || value.find('\0') != std::string_view::npos) {
        return false;
    }
    return value.front() == '/';
}

bool isAllowedDaemonEnvEntry(std::string_view entry, bool allowDevEnv) noexcept {
    const std::size_t eq = entry.find('=');
    if (eq == std::string_view::npos) return false;
    const std::string_view key = entry.substr(0, eq);
    const std::string_view value = entry.substr(eq + 1);
    if (key.empty() || startsWithIgnoreCaseAscii(key, "NODETOOL_SIDECAR_")) return false;
    if (!allowDevEnv && isDevLoaderEnvKey(key)) return false;

    bool allowed = false;
    for (const std::string_view name : kAllowedDaemonEnvVars) {
        if (key == name) {
            allowed = true;
            break;
        }
    }
    if (!allowed) {
        for (const std::string_view prefix : kAllowedDaemonEnvPrefixes) {
            if (key.starts_with(prefix)) {
                allowed = true;
                break;
            }
        }
    }
    if (!allowed && allowDevEnv) {
        for (const std::string_view name : kDevLoaderDaemonEnvVars) {
            if (key == name) {
                allowed = true;
                break;
            }
        }
        if (!allowed) {
            for (const std::string_view prefix : kDevLoaderDaemonEnvPrefixes) {
                if (key.starts_with(prefix)) {
                    allowed = true;
                    break;
                }
            }
        }
    }
    if (!allowed) return false;
    if (isAbsolutePathEnvKey(key) && !isValidAbsolutePosixPath(value)) return false;
    return true;
}

std::vector<std::string> buildDaemonEnvironment() {
    std::vector<std::string> out;
#if defined(__APPLE__)
    char* const* env = *_NSGetEnviron();
#else
    char* const* env = environ;
#endif
    if (env == nullptr) return out;
    bool allowDevEnv = false;
    for (char* const* p = env; *p != nullptr; ++p) {
        const std::string_view entry(*p);
        const std::size_t eq = entry.find('=');
        if (eq != std::string_view::npos && entry.substr(0, eq) == "NODETOOL_DAEMON_ALLOW_DEV_ENV") {
            allowDevEnv = trimAscii(entry.substr(eq + 1)) == "1";
        }
    }
    for (char* const* p = env; *p != nullptr; ++p) {
        const std::string_view entry(*p);
        if (isAllowedDaemonEnvEntry(entry, allowDevEnv)) {
            out.emplace_back(entry);
        }
    }
    return out;
}

// The read end of the inherited status pipe. One owning thread.
class PipeStatusChannel final : public StatusChannel {
public:
    explicit PipeStatusChannel(transport::Fd fd) noexcept : m_fd(std::move(fd)) {}

    Result<Json> read(Clock::time_point deadline, const std::atomic<bool>& stop) override {
        const int fd = m_fd.get();
        std::string line;
        std::array<char, 1024> buffer{};
        while (true) {
            if (stop.load()) return Error{Errc::Cancelled, "the client is shutting down", {}};
            const auto now = Clock::now();
            if (now >= deadline) return Error{Errc::Offline, "the daemon did not report its start in time", "start_timeout", true};
            const auto left = std::chrono::duration_cast<std::chrono::milliseconds>(deadline - now).count();
            pollfd entry{fd, POLLIN, 0};
            const int ready = ::poll(&entry, 1, static_cast<int>(std::min<long long>(left, 50)));
            if (ready < 0 && errno != EINTR) return Error{Errc::Internal, "poll failed", {}};
            if (ready <= 0) continue;
            const ssize_t n = ::read(fd, buffer.data(), buffer.size());
            if (n < 0 && (errno == EINTR || errno == EAGAIN)) continue;
            if (n <= 0) break;
            line.append(buffer.data(), static_cast<std::size_t>(n));
            if (line.find('\n') != std::string::npos) break;
        }
        return parseLaunchLine(std::move(line));
    }

private:
    transport::Fd m_fd;
};

} // namespace

// A double fork, a new session, stdio on /dev/null and the status pipe as the
// only inherited descriptor.
Result<std::unique_ptr<StatusChannel>> spawnDetached(const fs::path& binary, const fs::path& database,
                                                     const std::vector<std::string>& extra) {
    std::array<int, 2> fds{-1, -1};
    if (::pipe(fds.data()) != 0) return Error{Errc::Internal, "pipe failed", {}};
    transport::Fd readEnd(fds[0]);
    transport::Fd writeEnd(fds[1]);
    (void)::fcntl(readEnd.get(), F_SETFD, FD_CLOEXEC);

    // Everything the child needs exists before the fork: it only calls
    // async-signal-safe functions.
    std::vector<std::string> args = {binary.string(), "serve", "--database", database.string(), "--status",
                                     std::to_string(writeEnd.get())};
    args.insert(args.end(), extra.begin(), extra.end());
    std::vector<char*> argv;
    argv.reserve(args.size() + 1);
    for (auto& arg : args) argv.push_back(arg.data());
    argv.push_back(nullptr);
    std::vector<std::string> envStrings = buildDaemonEnvironment();
    std::vector<char*> envp;
    envp.reserve(envStrings.size() + 1);
    for (auto& entry : envStrings) envp.push_back(entry.data());
    envp.push_back(nullptr);
    const int statusFd = writeEnd.get();
    long maxFd = ::sysconf(_SC_OPEN_MAX);
    if (maxFd < 0 || maxFd > 65536) maxFd = 65536;

    const pid_t first = ::fork();
    if (first < 0) return Error{Errc::Internal, "fork failed", {}};
    if (first == 0) {
        (void)::setsid();
        const pid_t second = ::fork();
        if (second != 0) ::_exit(second < 0 ? 1 : 0);
        const int devNull = ::open("/dev/null", O_RDWR);
        if (devNull >= 0) {
            (void)::dup2(devNull, 0);
            (void)::dup2(devNull, 1);
            (void)::dup2(devNull, 2);
        }
        for (int fd = 3; fd < maxFd; ++fd) {
            if (fd != statusFd) (void)::close(fd);
        }
        ::execve(argv[0], argv.data(), envp.data());
        ::_exit(127);
    }
    int status = 0;
    while (::waitpid(first, &status, 0) < 0 && errno == EINTR) {}
    writeEnd.reset();
    if (!WIFEXITED(status) || WEXITSTATUS(status) != 0) return Error{Errc::Internal, "the daemon launcher failed", {}};
    return Result<std::unique_ptr<StatusChannel>>(std::make_unique<PipeStatusChannel>(std::move(readEnd)));
}

} // namespace nodetool::daemon::detail
