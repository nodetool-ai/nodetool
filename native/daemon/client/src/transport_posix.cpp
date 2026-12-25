#include "transport_platform.h"

#include <array>
#include <cerrno>
#include <chrono>
#include <cstring>
#include <csignal>
#include <thread>
#include <vector>
#include <system_error>

#include <fcntl.h>
#include <poll.h>
#include <sys/time.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/un.h>
#include <unistd.h>
#if defined(__APPLE__)
#include <mach-o/dyld.h>
#include <sys/ucred.h>
#endif

namespace nodetool::daemon::transport {
namespace fs = std::filesystem;

static_assert(kPollIn == POLLIN && kPollOut == POLLOUT && kPollErr == POLLERR && kPollHup == POLLHUP && kPollInvalid == POLLNVAL,
              "PollItem carries the flags of poll(2)");

namespace {

Error systemError(Errc code, const std::string& what, int err) {
    return Error{code, what + ": " + std::generic_category().message(err), {}};
}

Result<sockaddr_un> addressOf(const fs::path& socket) {
    sockaddr_un address{};
    address.sun_family = AF_UNIX;
    const std::string& text = socket.native();
    if (text.size() >= sizeof(address.sun_path)) {
        return Error{Errc::Invalid, "socket path does not fit sun_path: " + text, {}};
    }
    std::memcpy(address.sun_path, text.data(), text.size());
    return address;
}

Result<Fd> streamSocket() {
    Fd fd(::socket(AF_UNIX, SOCK_STREAM, 0));
    if (!fd.valid()) return systemError(Errc::Internal, "socket", errno);
    (void)::fcntl(fd.get(), F_SETFD, FD_CLOEXEC);
#if defined(SO_NOSIGPIPE)
    const int on = 1;
    (void)::setsockopt(fd.get(), SOL_SOCKET, SO_NOSIGPIPE, &on, sizeof(on));
#endif
    return fd;
}

Result<void> clearNonBlocking(int fd) {
    const int flags = ::fcntl(fd, F_GETFL, 0);
    if (flags < 0 ||
        ::fcntl(fd, F_SETFL, static_cast<int>(static_cast<unsigned>(flags) & ~static_cast<unsigned>(O_NONBLOCK))) != 0) {
        return systemError(Errc::Internal, "fcntl", errno);
    }
    return {};
}

} // namespace

void Fd::reset(int fd) noexcept {
    if (m_fd >= 0) ::close(m_fd);
    m_fd = fd;
}

Result<WakePipe> makeWakePipe() {
    std::array<int, 2> fds{-1, -1};
    if (::pipe(fds.data()) != 0) return systemError(Errc::Internal, "pipe", errno);
    WakePipe out{Fd(fds[0]), Fd(fds[1])};
    for (const int fd : fds) {
        (void)::fcntl(fd, F_SETFD, FD_CLOEXEC);
        if (auto ok = setNonBlocking(fd); !ok) return ok.error();
    }
    return out;
}

void wake(int writeFd) noexcept {
    const char byte = 1;
    while (::write(writeFd, &byte, 1) < 0 && errno == EINTR) {}
}

void drainWake(int readFd) noexcept {
    std::array<char, 256> buffer{};
    while (::read(readFd, buffer.data(), buffer.size()) > 0) {}
}

Result<void> detail::fillEndpointAddress(Endpoint& endpoint) {
    auto runtime = wire::runtimeDir();
    if (!runtime) return runtime.error();
    endpoint.socketDir = wire::endpointDir(runtime.value());
    auto socket = wire::socketPath(runtime.value(), wire::endpointKey(endpoint.identity));
    if (!socket) return socket.error();
    endpoint.socket = std::move(socket).value();
    return {};
}

namespace {

// <rt> is a real folder of this user with mode 0700, and no other user can
// rename or replace a folder above it: each one up to the first folder of root
// is a real folder of this user that only this user can write. A Node client
// has no peer uid check, so these folders protect its socket path (F1 of the
// T1 review). `create` makes a missing <rt> with mode 0700, as the
// /tmp/nodetool-<uid> fallback needs.
Result<void> checkRuntimeDir(const fs::path& runtime, bool create) {
    if (create && ::mkdir(runtime.c_str(), 0700) != 0 && errno != EEXIST) {
        return systemError(Errc::Internal, "cannot create " + runtime.string(), errno);
    }
    struct stat st {};
    if (::lstat(runtime.c_str(), &st) != 0) {
        if (errno == ENOENT) return Error{Errc::NotFound, "no runtime folder " + runtime.string(), {}};
        return systemError(Errc::Internal, "cannot stat " + runtime.string(), errno);
    }
    if (S_ISLNK(st.st_mode)) return Error{Errc::Unauthorized, runtime.string() + " is a symlink", "endpoint_dir"};
    if (!S_ISDIR(st.st_mode)) return Error{Errc::Unauthorized, runtime.string() + " is not a folder", "endpoint_dir"};
    if (st.st_uid != ::getuid()) return Error{Errc::Unauthorized, runtime.string() + " has another owner", "endpoint_dir"};
    if ((st.st_mode & 0777U) != 0700U) {
        return Error{Errc::Unauthorized, runtime.string() + " does not have mode 0700", "endpoint_dir"};
    }
    for (fs::path parent = runtime.parent_path(); !parent.empty(); parent = parent.parent_path()) {
        struct stat above {};
        if (::lstat(parent.c_str(), &above) != 0) return systemError(Errc::Unauthorized, "cannot stat " + parent.string(), errno);
        // A folder of root is a system folder: the walk ends there.
        if (above.st_uid == 0) break;
        if (!S_ISDIR(above.st_mode)) return Error{Errc::Unauthorized, parent.string() + " is not a real folder", "endpoint_dir"};
        if (above.st_uid != ::getuid()) return Error{Errc::Unauthorized, parent.string() + " has another owner", "endpoint_dir"};
        if ((above.st_mode & 0022U) != 0U) {
            return Error{Errc::Unauthorized, parent.string() + " is writable by other users", "endpoint_dir"};
        }
        if (parent == parent.parent_path()) break;
    }
    return {};
}

} // namespace

Result<void> checkEndpointDir(const fs::path& dir, bool create) {
    if (auto runtime = checkRuntimeDir(dir.parent_path(), create); !runtime) return runtime.error();
    if (create) {
        if (::mkdir(dir.c_str(), 0700) != 0 && errno != EEXIST) {
            return systemError(Errc::Internal, "cannot create " + dir.string(), errno);
        }
    }
    struct stat st {};
    if (::lstat(dir.c_str(), &st) != 0) {
        if (errno == ENOENT) return Error{Errc::NotFound, "no endpoint folder " + dir.string(), {}};
        return systemError(Errc::Internal, "cannot stat " + dir.string(), errno);
    }
    if (S_ISLNK(st.st_mode)) return Error{Errc::Unauthorized, dir.string() + " is a symlink", "endpoint_dir"};
    if (!S_ISDIR(st.st_mode)) return Error{Errc::Unauthorized, dir.string() + " is not a folder", "endpoint_dir"};
    if (st.st_uid != ::getuid()) return Error{Errc::Unauthorized, dir.string() + " has another owner", "endpoint_dir"};
    if ((st.st_mode & 0777U) != 0700U) {
        return Error{Errc::Unauthorized, dir.string() + " does not have mode 0700", "endpoint_dir"};
    }
    return {};
}

Result<Fd> connectEndpoint(const Endpoint& endpoint) {
    if (auto dir = checkEndpointDir(endpoint.socketDir, false); !dir) return dir.error();
    auto address = addressOf(endpoint.socket);
    if (!address) return address.error();
    auto fd = streamSocket();
    if (!fd) return fd.error();
    // FS-20: use non-blocking connect() with bounded poll/retry slices so a stalled
    // daemon with a full listen backlog never blocks the client IO thread indefinitely.
    if (auto nb = setNonBlocking(fd.value().get()); !nb) return nb.error();
    constexpr auto kConnectTimeout = std::chrono::milliseconds(1000);
    const auto deadline = std::chrono::steady_clock::now() + kConnectTimeout;
    while (true) {
        // NOLINTNEXTLINE(cppcoreguidelines-pro-type-reinterpret-cast): the sockaddr idiom
        const int rc = ::connect(fd.value().get(), reinterpret_cast<const sockaddr*>(&address.value()), sizeof(sockaddr_un));
        if (rc == 0) break;
        const int err = errno;
        if (err == EINTR) continue;
        if (err == EISCONN) break;
        if (err == ENOENT || err == ECONNREFUSED) {
            return Error{Errc::NotFound, "no daemon listens at " + endpoint.socket.string(), {}};
        }
        if (err == EINPROGRESS) {
            while (true) {
                const auto now = std::chrono::steady_clock::now();
                if (now >= deadline) {
                    return Error{Errc::Offline, "connect " + endpoint.socket.string() + ": timed out", "connect_timeout", true};
                }
                const auto leftMs = std::chrono::duration_cast<std::chrono::milliseconds>(deadline - now).count();
                const int sliceMs = static_cast<int>(leftMs < 50 ? (leftMs > 0 ? leftMs : 1) : 50);
                pollfd pfd{fd.value().get(), POLLOUT, 0};
                const int ready = ::poll(&pfd, 1, sliceMs);
                if (ready < 0) {
                    if (errno == EINTR) continue;
                    return Error{Errc::Offline,
                                 "poll connect " + endpoint.socket.string() + ": " + std::generic_category().message(errno),
                                 {},
                                 true};
                }
                if (ready == 0) continue;
                int soErr = 0;
                socklen_t soLen = sizeof(soErr);
                if (::getsockopt(fd.value().get(), SOL_SOCKET, SO_ERROR, &soErr, &soLen) != 0) {
                    return Error{Errc::Offline,
                                 "getsockopt SO_ERROR " + endpoint.socket.string() + ": " +
                                     std::generic_category().message(errno),
                                 {},
                                 true};
                }
                if (soErr == 0) break;
                if (soErr == ENOENT || soErr == ECONNREFUSED) {
                    return Error{Errc::NotFound, "no daemon listens at " + endpoint.socket.string(), {}};
                }
                return Error{Errc::Offline,
                             "connect " + endpoint.socket.string() + ": " + std::generic_category().message(soErr),
                             {},
                             true};
            }
            break;
        }
        if (err == EAGAIN || err == EWOULDBLOCK) {
            const auto now = std::chrono::steady_clock::now();
            if (now >= deadline) {
                return Error{Errc::Offline, "connect " + endpoint.socket.string() + ": timed out", "connect_timeout", true};
            }
            const auto leftMs = std::chrono::duration_cast<std::chrono::milliseconds>(deadline - now).count();
            const int sliceMs = static_cast<int>(leftMs < 25 ? (leftMs > 0 ? leftMs : 1) : 25);
            std::this_thread::sleep_for(std::chrono::milliseconds(sliceMs));
            continue;
        }
        return Error{Errc::Offline, "connect " + endpoint.socket.string() + ": " + std::generic_category().message(err), {}, true};
    }
    if (auto blk = clearNonBlocking(fd.value().get()); !blk) return blk.error();
    uid_t uid = 0;
#if defined(__APPLE__)
    gid_t gid = 0;
    if (::getpeereid(fd.value().get(), &uid, &gid) != 0) return systemError(Errc::Unauthorized, "getpeereid", errno);
#else
    ucred credentials{};
    socklen_t length = sizeof(credentials);
    if (::getsockopt(fd.value().get(), SOL_SOCKET, SO_PEERCRED, &credentials, &length) != 0) {
        return systemError(Errc::Unauthorized, "SO_PEERCRED", errno);
    }
    uid = credentials.uid;
#endif
    if (uid != ::getuid()) return Error{Errc::Unauthorized, "the daemon socket belongs to another user", "peer_uid"};
    return fd;
}

Result<Fd> listenEndpoint(const Endpoint& endpoint) {
    if (auto dir = checkEndpointDir(endpoint.socketDir, true); !dir) return dir.error();
    auto address = addressOf(endpoint.socket);
    if (!address) return address.error();
    // The caller holds writer.lock for this folder, so a file here is a leftover (6.2, step 6).
    (void)::unlink(endpoint.socket.c_str());
    auto fd = streamSocket();
    if (!fd) return fd.error();
    // NOLINTNEXTLINE(cppcoreguidelines-pro-type-reinterpret-cast): the sockaddr idiom
    if (::bind(fd.value().get(), reinterpret_cast<const sockaddr*>(&address.value()), sizeof(sockaddr_un)) != 0) {
        return systemError(Errc::Internal, "bind " + endpoint.socket.string(), errno);
    }
    (void)::chmod(endpoint.socket.c_str(), 0600);
    if (::listen(fd.value().get(), 64) != 0) return systemError(Errc::Internal, "listen", errno);
    if (auto ok = setNonBlocking(fd.value().get()); !ok) return ok.error();
    return fd;
}

Fd acceptStream(Handle listener) noexcept {
    while (true) {
        Fd fd(::accept(listener, nullptr, nullptr));
        if (!fd.valid()) {
            if (errno == EINTR) continue;
            return {};
        }
        (void)::fcntl(fd.get(), F_SETFD, FD_CLOEXEC);
        // Not setNonBlocking: its error text allocates, and this function does not throw.
        const int flags = ::fcntl(fd.get(), F_GETFL, 0);
        if (flags < 0 || ::fcntl(fd.get(), F_SETFL, static_cast<int>(static_cast<unsigned>(flags) | static_cast<unsigned>(O_NONBLOCK))) != 0) {
            continue;
        }
#if defined(SO_NOSIGPIPE)
        const int on = 1;
        (void)::setsockopt(fd.get(), SOL_SOCKET, SO_NOSIGPIPE, &on, sizeof(on));
#endif
        return fd;
    }
}

void removeEndpoint(const Endpoint& endpoint) noexcept { (void)::unlink(endpoint.socket.c_str()); }

int pollStreams(std::span<PollItem> items, int timeoutMs) noexcept {
    try {
        std::vector<pollfd> fds;
        fds.reserve(items.size());
        for (const PollItem& item : items) fds.push_back({item.fd, item.events, 0});
        const int ready = ::poll(fds.data(), static_cast<nfds_t>(fds.size()), timeoutMs);
        if (ready < 0) return errno == EINTR ? 0 : -1;
        for (std::size_t i = 0; i < items.size(); ++i) items[i].revents = fds[i].revents;
        return ready;
    } catch (...) {
        return -1;
    }
}

std::ptrdiff_t sendSome(Handle fd, std::span<const std::byte> bytes) noexcept {
#if defined(MSG_NOSIGNAL)
    const int flags = MSG_NOSIGNAL;
#else
    const int flags = 0;
#endif
    while (true) {
        const ssize_t n = ::send(fd, bytes.data(), bytes.size(), flags);
        if (n >= 0) return n;
        if (errno == EINTR) continue;
        return errno == EAGAIN || errno == EWOULDBLOCK ? kIoWouldBlock : kIoBroken;
    }
}

std::ptrdiff_t recvSome(Handle fd, std::span<std::byte> bytes) noexcept {
    while (true) {
        const ssize_t n = ::recv(fd, bytes.data(), bytes.size(), 0);
        if (n >= 0) return n;
        if (errno == EINTR) continue;
        return errno == EAGAIN || errno == EWOULDBLOCK ? kIoWouldBlock : kIoBroken;
    }
}

void shutdownWrite(Handle fd) noexcept {
    if (fd >= 0) (void)::shutdown(fd, SHUT_WR);
}

void setIoTimeout(Handle fd, std::chrono::milliseconds timeout) noexcept {
    timeval value{};
    value.tv_sec = static_cast<decltype(value.tv_sec)>(timeout.count() / 1000);
    value.tv_usec = static_cast<decltype(value.tv_usec)>((timeout.count() % 1000) * 1000);
    (void)::setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &value, sizeof(value));
    (void)::setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &value, sizeof(value));
}

// On a blocking socket recv waits, and SO_RCVTIMEO ends the wait with EAGAIN.
std::ptrdiff_t recvWait(Handle fd, std::span<std::byte> bytes) noexcept { return recvSome(fd, bytes); }

long peerPid(int fd) noexcept {
#if defined(__APPLE__)
    pid_t pid = 0;
    socklen_t length = sizeof(pid);
    if (::getsockopt(fd, SOL_LOCAL, LOCAL_PEERPID, &pid, &length) != 0) return 0;
    return pid;
#else
    ucred credentials{};
    socklen_t length = sizeof(credentials);
    if (::getsockopt(fd, SOL_SOCKET, SO_PEERCRED, &credentials, &length) != 0) return 0;
    return credentials.pid;
#endif
}

Result<void> setNonBlocking(int fd) {
    const int flags = ::fcntl(fd, F_GETFL, 0);
    if (flags < 0 || ::fcntl(fd, F_SETFL, static_cast<int>(static_cast<unsigned>(flags) | static_cast<unsigned>(O_NONBLOCK))) != 0) return systemError(Errc::Internal, "fcntl", errno);
    return {};
}

Result<void> writeAll(int fd, std::span<const std::byte> bytes) {
    std::size_t done = 0;
    while (done < bytes.size()) {
#if defined(MSG_NOSIGNAL)
        const ssize_t n = ::send(fd, bytes.data() + done, bytes.size() - done, MSG_NOSIGNAL);
#else
        const ssize_t n = ::send(fd, bytes.data() + done, bytes.size() - done, 0);
#endif
        if (n < 0) {
            if (errno == EINTR) continue;
            return systemError(Errc::Offline, "send", errno);
        }
        done += static_cast<std::size_t>(n);
    }
    return {};
}

Result<void> writeAllFile(int fd, std::string_view text) {
    std::size_t done = 0;
    while (done < text.size()) {
        const ssize_t n = ::write(fd, text.data() + done, text.size() - done);
        if (n < 0) {
            if (errno == EINTR) continue;
            return systemError(Errc::Internal, "write", errno);
        }
        done += static_cast<std::size_t>(n);
    }
    return {};
}

void closeFile(int fd) noexcept {
    if (fd >= 0) (void)::close(fd);
}

std::int64_t selfPid() noexcept { return static_cast<std::int64_t>(::getpid()); }

bool processGone(std::int64_t pid) noexcept { return ::kill(static_cast<pid_t>(pid), 0) != 0 && errno == ESRCH; }

void ignoreBrokenPipeSignal() noexcept { (void)std::signal(SIGPIPE, SIG_IGN); }

void useUtf8Paths() noexcept {}

std::vector<std::string> utf8Arguments(int argc, char** argv) { return std::vector<std::string>(argv, argv + argc); }

fs::path selfExecutable() {
#if defined(__APPLE__)
    std::uint32_t size = 0;
    (void)_NSGetExecutablePath(nullptr, &size);
    std::string buffer(size, '\0');
    if (_NSGetExecutablePath(buffer.data(), &size) != 0) return {};
    buffer.resize(std::strlen(buffer.c_str()));
    std::error_code ec;
    auto resolved = fs::canonical(buffer, ec);
    return ec ? fs::path(buffer) : resolved;
#else
    std::error_code ec;
    auto resolved = fs::read_symlink("/proc/self/exe", ec);
    return ec ? fs::path() : resolved;
#endif
}

} // namespace nodetool::daemon::transport
