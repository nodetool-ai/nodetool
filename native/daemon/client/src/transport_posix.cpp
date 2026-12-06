#include "nodetool/daemon/transport.h"

#include <array>
#include <cerrno>
#include <chrono>
#include <cstring>
#include <random>
#include <system_error>

#include <fcntl.h>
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

Result<Endpoint> endpointFor(const fs::path& database) {
    if (database.empty() || !database.has_filename()) {
        return Error{Errc::Invalid, "the database path names no file", "database"};
    }
    std::error_code ec;
    const fs::path absolute = fs::absolute(database, ec);
    if (ec) return Error{Errc::Invalid, "cannot resolve " + database.string() + ": " + ec.message(), "database"};
    Endpoint out;
    auto identity = wire::readFolderIdentity(absolute.parent_path());
    if (!identity) return identity.error();
    out.identity = identity.value();
    out.dbDir = fs::canonical(absolute.parent_path(), ec);
    if (ec) return Error{Errc::Invalid, "cannot resolve " + absolute.parent_path().string() + ": " + ec.message(), "database"};
    out.fileName = absolute.filename().string();
    out.database = out.dbDir / out.fileName;
    auto rule = wire::caseRuleFor(out.dbDir);
    if (!rule) return rule.error();
    out.caseRule = rule.value();
    auto runtime = wire::runtimeDir();
    if (!runtime) return runtime.error();
    out.socketDir = wire::endpointDir(runtime.value());
    auto socket = wire::socketPath(runtime.value(), wire::endpointKey(out.identity));
    if (!socket) return socket.error();
    out.socket = std::move(socket).value();
    return out;
}

bool namesDatabase(const Endpoint& endpoint, const fs::path& path) {
    if (path.empty() || !path.has_filename()) return false;
    std::error_code ec;
    const fs::path absolute = fs::absolute(path, ec);
    if (ec) return false;
    struct stat st {};
    if (::stat(absolute.parent_path().c_str(), &st) != 0 || !S_ISDIR(st.st_mode)) return false;
    const wire::FolderIdentity folder{static_cast<std::uint64_t>(st.st_dev), static_cast<std::uint64_t>(st.st_ino)};
    return wire::sameDatabase(endpoint.identity, endpoint.fileName, folder, absolute.filename().string(),
                              endpoint.caseRule);
}

Result<void> checkEndpointDir(const fs::path& dir, bool create) {
    if (create) {
        std::error_code ec;
        fs::create_directories(dir.parent_path(), ec);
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

Result<Fd> connectUnix(const Endpoint& endpoint) {
    if (auto dir = checkEndpointDir(endpoint.socketDir, false); !dir) return dir.error();
    auto address = addressOf(endpoint.socket);
    if (!address) return address.error();
    auto fd = streamSocket();
    if (!fd) return fd.error();
    int rc = 0;
    do {
        // NOLINTNEXTLINE(cppcoreguidelines-pro-type-reinterpret-cast): the sockaddr idiom
        rc = ::connect(fd.value().get(), reinterpret_cast<const sockaddr*>(&address.value()), sizeof(sockaddr_un));
    } while (rc != 0 && errno == EINTR);
    if (rc != 0) {
        const int err = errno;
        if (err == ENOENT || err == ECONNREFUSED) return Error{Errc::NotFound, "no daemon listens at " + endpoint.socket.string(), {}};
        return systemError(Errc::Offline, "connect " + endpoint.socket.string(), err);
    }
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

Result<Fd> listenUnix(const Endpoint& endpoint) {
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

std::string randomHex32() {
    std::random_device device;
    static constexpr std::string_view kHex = "0123456789abcdef";
    std::string out;
    out.reserve(32);
    for (int i = 0; i < 4; ++i) {
        std::uint32_t word = device();
        for (int j = 0; j < 8; ++j) {
            out.push_back(kHex[word & 0xFU]);
            word >>= 4U;
        }
    }
    return out;
}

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

std::int64_t nowMs() noexcept {
    return std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::system_clock::now().time_since_epoch())
        .count();
}

} // namespace nodetool::daemon::transport
