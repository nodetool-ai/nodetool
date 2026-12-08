#include "migrate_helper.h"

#include "nodetool/daemon/transport.h"

#include <array>
#include <cerrno>
#include <cstring>

#include <fcntl.h>
#include <poll.h>
#include <signal.h>
#include <sys/wait.h>
#include <unistd.h>

namespace nodetool::daemon::server::detail {
namespace fs = std::filesystem;
using Clock = std::chrono::steady_clock;

namespace {

// The most output that is kept. The rest is read and dropped, so the helper never blocks on a full pipe.
constexpr std::size_t kKeepBytes = 64U << 10U;

// Reads what the pipe holds now. False at the end of the stream.
bool drain(int fd, std::string& output) {
    std::array<char, 4096> buffer{};
    while (true) {
        const ssize_t n = ::read(fd, buffer.data(), buffer.size());
        if (n > 0) {
            output.append(buffer.data(), static_cast<std::size_t>(n));
            if (output.size() > kKeepBytes) output.erase(0, output.size() - kKeepBytes);
            continue;
        }
        if (n == 0) return false;
        return errno == EINTR || errno == EAGAIN;
    }
}

} // namespace

HelperEnd runHelperProcess(const fs::path& helper, const std::vector<std::string>& args, Clock::time_point deadline) {
    HelperEnd end;
    std::array<int, 2> fds{-1, -1};
    if (::pipe(fds.data()) != 0) {
        end.error = "pipe failed";
        return end;
    }
    transport::Fd readEnd(fds[0]);
    transport::Fd writeEnd(fds[1]);
    (void)::fcntl(readEnd.get(), F_SETFL, O_NONBLOCK);

    // Everything the child needs exists before the fork: it only calls
    // async-signal-safe functions.
    std::vector<std::string> owned = {helper.string()};
    owned.insert(owned.end(), args.begin(), args.end());
    std::vector<char*> argv;
    argv.reserve(owned.size() + 1);
    for (auto& arg : owned) argv.push_back(arg.data());
    argv.push_back(nullptr);
    const int outFd = writeEnd.get();
    long maxFd = ::sysconf(_SC_OPEN_MAX);
    if (maxFd < 0 || maxFd > 65536) maxFd = 65536;

    // A child of this process, so the helper finds the daemon as its parent.
    const pid_t pid = ::fork();
    if (pid < 0) {
        end.error = "fork failed";
        return end;
    }
    if (pid == 0) {
        const int devNull = ::open("/dev/null", O_RDONLY);
        if (devNull >= 0) (void)::dup2(devNull, 0);
        (void)::dup2(outFd, 1);
        (void)::dup2(outFd, 2);
        // No other descriptor goes to the helper: not the lock, the log or the status channel.
        for (int fd = 3; fd < maxFd; ++fd) (void)::close(fd);
        ::execv(argv[0], argv.data());
        const char* text = "cannot execute nodetool-migrate\n";
        (void)!::write(2, text, std::strlen(text));
        ::_exit(127);
    }
    writeEnd.reset();
    end.started = true;

    int status = 0;
    bool reaped = false;
    bool open = true;
    while (!reaped) {
        if (open) {
            pollfd entry{readEnd.get(), POLLIN, 0};
            (void)::poll(&entry, 1, 50);
            open = drain(readEnd.get(), end.output);
        } else {
            (void)::poll(nullptr, 0, 20);
        }
        const pid_t got = ::waitpid(pid, &status, WNOHANG);
        if (got == pid) {
            reaped = true;
        } else if (got < 0 && errno != EINTR) {
            // No such child: nothing is left to wait for.
            end.status = -1;
            return end;
        } else if (Clock::now() >= deadline) {
            end.timedOut = true;
            (void)::kill(pid, SIGKILL);
            while (::waitpid(pid, &status, 0) < 0 && errno == EINTR) {}
            reaped = true;
        }
    }
    if (open) (void)drain(readEnd.get(), end.output);
    end.status = !end.timedOut && WIFEXITED(status) ? WEXITSTATUS(status) : -1;
    return end;
}

} // namespace nodetool::daemon::server::detail
