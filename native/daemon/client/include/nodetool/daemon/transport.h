#pragma once

#include "nodetool/core/result.h"
#include "nodetool/daemon/wire/paths.h"

#include <cstddef>
#include <filesystem>
#include <span>
#include <string>
#include <string_view>

// The Unix socket transport of daemon.md 4.1, shared by the client library
// and the daemon. macOS and Linux only: the named pipe ships in S2.
namespace nodetool::daemon::transport {

// Owns one file descriptor (rule 6). One owning thread.
class Fd {
public:
    Fd() noexcept = default;
    explicit Fd(int fd) noexcept : m_fd(fd) {}
    Fd(const Fd&) = delete;
    Fd& operator=(const Fd&) = delete;
    Fd(Fd&& other) noexcept : m_fd(other.release()) {}
    Fd& operator=(Fd&& other) noexcept {
        if (this != &other) reset(other.release());
        return *this;
    }
    ~Fd() { reset(); }
    int get() const noexcept { return m_fd; }
    bool valid() const noexcept { return m_fd >= 0; }
    int release() noexcept {
        const int fd = m_fd;
        m_fd = -1;
        return fd;
    }
    void reset(int fd = -1) noexcept;

private:
    int m_fd = -1;
};

// A non-blocking, close-on-exec pipe: `read` wakes a poll loop, `write` is the
// handoff from another thread. Each end has one owner.
struct WakePipe {
    Fd read;
    Fd write;
};
Result<WakePipe> makeWakePipe();
// One byte into the pipe. A full pipe already wakes the reader. Thread-safe.
void wake(int writeFd) noexcept;
// Empties the pipe. Reader thread only.
void drainWake(int readFd) noexcept;

// Where the daemon of one database listens, computed from the folder's identity
// and never read from a file (4.1). Immutable value.
struct Endpoint {
    std::filesystem::path dbDir;     // canonical folder of the database
    std::filesystem::path database;  // dbDir / fileName
    std::string fileName;
    wire::FolderIdentity identity;
    wire::CaseRule caseRule = wire::CaseRule::Exact;
    std::filesystem::path socketDir;  // <rt>/nodetool-daemon
    std::filesystem::path socket;     // <rt>/nodetool-daemon/<key>.sock
};
// Creates the database's folder when it is missing.
Result<Endpoint> endpointFor(const std::filesystem::path& database);
// Whether `path` names the database of `endpoint` by the test of 4.1.
bool namesDatabase(const Endpoint& endpoint, const std::filesystem::path& path);

// <rt>/nodetool-daemon is a real folder of this user with mode 0700. `create`
// makes it when it is missing. Refuses a symlink, another owner and another mode.
Result<void> checkEndpointDir(const std::filesystem::path& dir, bool create);

// Connects and checks the peer's uid. NotFound: no daemon listens there.
Result<Fd> connectUnix(const Endpoint& endpoint);
// Binds and listens. The caller holds writer.lock, so it removes a leftover file first.
Result<Fd> listenUnix(const Endpoint& endpoint);
// The peer's process id, or 0 when the platform does not tell.
long peerPid(int fd) noexcept;

// poll(2) flags are signed. These keep the bit tests in an unsigned type.
inline bool pollHas(short revents, int mask) noexcept {
    return (static_cast<unsigned>(revents) & static_cast<unsigned>(mask)) != 0U;
}
inline short pollWith(short events, int flag) noexcept {
    return static_cast<short>(static_cast<unsigned>(events) | static_cast<unsigned>(flag));
}

Result<void> setNonBlocking(int fd);
// Blocking helpers for the handshake of a client: all bytes or an error.
Result<void> writeAll(int fd, std::span<const std::byte> bytes);
// All of `text` into a file descriptor.
Result<void> writeAllFile(int fd, std::string_view text);

// 32 lowercase hex characters from the system's random source.
std::string randomHex32();
// This process's executable, or empty.
std::filesystem::path selfExecutable();
std::int64_t nowMs() noexcept;

} // namespace nodetool::daemon::transport
