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

constexpr std::array<std::string_view, 2> kStrippedDaemonEnvVars{
    "NODETOOL_SIDECAR_TOKEN",
    "NODETOOL_SIDECAR_URL",
};

bool isStrippedDaemonEnvEntry(std::string_view entry) noexcept {
    const std::size_t eq = entry.find('=');
    const std::string_view key = eq == std::string_view::npos ? entry : entry.substr(0, eq);
    for (const std::string_view name : kStrippedDaemonEnvVars) {
        if (key == name) return true;
    }
    return false;
}

std::vector<std::string> buildDaemonEnvironment() {
    std::vector<std::string> out;
#if defined(__APPLE__)
    char* const* env = *_NSGetEnviron();
#else
    char* const* env = environ;
#endif
    if (env == nullptr) return out;
    for (char* const* p = env; *p != nullptr; ++p) {
        const std::string_view entry(*p);
        if (!isStrippedDaemonEnvEntry(entry)) {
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
