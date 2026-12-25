#pragma once

#include "nodetool/core/result.h"
#include "nodetool/daemon/wire/paths.h"

#include <chrono>
#include <cstddef>
#include <cstdint>
#include <filesystem>
#include <span>
#include <string>
#include <string_view>
#include <vector>

// The transport of daemon.md 4.1, shared by the client library and the
// daemon: one interface with a file per platform. transport_posix.cpp is the
// Unix stream socket of macOS and Linux. transport_win.cpp is the Windows
// named pipe, where overlapped operations stand behind the same readiness
// calls. transport_common.cpp holds what needs no system call of its own.
namespace nodetool::daemon::transport {

#if defined(_WIN32)
// One pipe end, one pipe listener or one wake event (transport_win.cpp).
class Stream;
using Handle = Stream*;
inline constexpr Handle kNoHandle = nullptr;
inline constexpr std::string_view kDaemonExecutableName = "nodetool-daemon.exe";
#else
// A file descriptor.
using Handle = int;
inline constexpr Handle kNoHandle = -1;
inline constexpr std::string_view kDaemonExecutableName = "nodetool-daemon";
#endif

// Owns one transport handle (rule 6). One owning thread.
// On Windows the close has two stages (11.1): it cancels the pending
// operations of the handle, and it frees the buffers only when each
// completion has arrived, the aborted ones included.
class Fd {
public:
    Fd() noexcept = default;
    explicit Fd(Handle fd) noexcept : m_fd(fd) {}
    Fd(const Fd&) = delete;
    Fd& operator=(const Fd&) = delete;
    Fd(Fd&& other) noexcept : m_fd(other.release()) {}
    Fd& operator=(Fd&& other) noexcept {
        if (this != &other) reset(other.release());
        return *this;
    }
    ~Fd() { reset(); }
    Handle get() const noexcept { return m_fd; }
    bool valid() const noexcept { return m_fd != kNoHandle; }
    Handle release() noexcept {
        const Handle fd = m_fd;
        m_fd = kNoHandle;
        return fd;
    }
    void reset(Handle fd = kNoHandle) noexcept;

private:
    Handle m_fd = kNoHandle;
};

// A wake-up for a poll loop: `read` becomes readable after wake(write), and
// `write` is the handoff from another thread. Each end has one owner.
struct WakePipe {
    Fd read;
    Fd write;
};
Result<WakePipe> makeWakePipe();
// Wakes the reader. A wake-up that is already there stays one. Thread-safe.
void wake(Handle writeEnd) noexcept;
// Takes the wake-ups. Reader thread only.
void drainWake(Handle readEnd) noexcept;

// Where the daemon of one database listens, computed from the folder's identity
// and never read from a file (4.1). Immutable value.
struct Endpoint {
    std::filesystem::path dbDir;     // canonical folder of the database
    std::filesystem::path database;  // dbDir / fileName
    std::string fileName;            // UTF-8
    wire::FolderIdentity identity;
    wire::CaseRule caseRule = wire::CaseRule::Exact;
    std::filesystem::path socketDir;  // <rt>/nodetool-daemon. Empty on Windows.
    // <rt>/nodetool-daemon/<key>.sock, or \\.\pipe\nodetool-daemon-<key> on Windows.
    std::filesystem::path socket;
};
// Creates the database's folder when it is missing.
Result<Endpoint> endpointFor(const std::filesystem::path& database);
// Whether `path` names the database of `endpoint` by the test of 4.1.
bool namesDatabase(const Endpoint& endpoint, const std::filesystem::path& path);

// <rt>/nodetool-daemon and <rt> are real folders of this user with mode 0700,
// and each folder above <rt> up to the first folder of root is a real folder
// of this user that only this user can write. `create` makes a missing <rt>
// and <rt>/nodetool-daemon. Refuses a symlink, another owner and another mode
// with the subject `endpoint_dir`. Windows has no such folder and answers
// success.
Result<void> checkEndpointDir(const std::filesystem::path& dir, bool create);

// Connects and checks the peer: its uid on POSIX, the owner SID of the pipe
// on Windows, after the open rules of 4.1. NotFound: no daemon listens there.
Result<Fd> connectEndpoint(const Endpoint& endpoint);
// Listens. The caller holds writer.lock, so a leftover socket file is removed
// first. On Windows the pipe admits the current user's SID only, refuses
// remote clients, and its first instance must be the first of that name.
Result<Fd> listenEndpoint(const Endpoint& endpoint);
// The next client that waits on a listener, ready for sendSome and recvSome.
// Not valid: no client waits. On Windows the listener then holds a new free
// instance.
Fd acceptStream(Handle listener) noexcept;
// Removes the socket file. Windows removes a pipe with its last handle.
void removeEndpoint(const Endpoint& endpoint) noexcept;
// The peer's process id, or 0 when the platform does not tell.
long peerPid(Handle fd) noexcept;

// The readiness wait of a loop: poll(2) on POSIX. On Windows a stream is
// readable when a read has ended and writable when no write is pending.
struct PollItem {
    Handle fd = kNoHandle;  // kNoHandle: the entry is ignored
    short events = 0;
    short revents = 0;
};
inline constexpr short kPollIn = 0x01;
inline constexpr short kPollOut = 0x04;
inline constexpr short kPollErr = 0x08;
inline constexpr short kPollHup = 0x10;
inline constexpr short kPollInvalid = 0x20;
// The count of entries with events, 0 at the timeout or an interrupt, below 0
// on failure. A timeout below 0 waits with no limit.
int pollStreams(std::span<PollItem> items, int timeoutMs) noexcept;

// These keep the bit tests in an unsigned type.
inline bool pollHas(short revents, int mask) noexcept {
    return (static_cast<unsigned>(revents) & static_cast<unsigned>(mask)) != 0U;
}
inline short pollWith(short events, int flag) noexcept {
    return static_cast<short>(static_cast<unsigned>(events) | static_cast<unsigned>(flag));
}

// Results of sendSome and recvSome below zero.
inline constexpr std::ptrdiff_t kIoWouldBlock = -1;
inline constexpr std::ptrdiff_t kIoBroken = -2;
// Hands bytes to the stream without a wait: the count taken, kIoWouldBlock
// or kIoBroken.
std::ptrdiff_t sendSome(Handle fd, std::span<const std::byte> bytes) noexcept;
// Takes bytes without a wait: the count, 0 at the end of the stream,
// kIoWouldBlock or kIoBroken.
std::ptrdiff_t recvSome(Handle fd, std::span<std::byte> bytes) noexcept;
// Half-closes the write direction while leaving reads open so the peer can read
// queued frames (such as Goodbye) before EOF without hitting ECONNRESET/EPIPE.
// POSIX: shutdown(fd, SHUT_WR). Windows named pipes have no half-close (no-op).
void shutdownWrite(Handle fd) noexcept;

// The blocking calls of a client's handshake. setIoTimeout bounds each one. 0: no bound.
void setIoTimeout(Handle fd, std::chrono::milliseconds timeout) noexcept;
// All bytes or an error.
Result<void> writeAll(Handle fd, std::span<const std::byte> bytes);
// Waits for bytes: the count, 0 at the end of the stream, below 0 on failure or at the timeout.
std::ptrdiff_t recvWait(Handle fd, std::span<std::byte> bytes) noexcept;
// After the handshake: sendSome and recvSome never wait. A pipe never does.
Result<void> setNonBlocking(Handle fd);

// All of `text` into a C runtime file descriptor.
Result<void> writeAllFile(int fd, std::string_view text);
// Closes a C runtime file descriptor. Below 0: nothing.
void closeFile(int fd) noexcept;

// 32 lowercase hex characters from the system's random source.
std::string randomHex32();
// This process's executable, or empty.
std::filesystem::path selfExecutable();
std::int64_t nowMs() noexcept;
std::int64_t selfPid() noexcept;
// True when no process has this id. A process of another user counts as present.
bool processGone(std::int64_t pid) noexcept;
// A write to a closed stream gives an error and no signal. Once per process.
void ignoreBrokenPipeSignal() noexcept;
// Narrow path text of this process is UTF-8. Windows only: POSIX paths are
// bytes. For the daemon and the test programs, not for a host app.
void useUtf8Paths() noexcept;
// The arguments of main as UTF-8, the program name first. Windows reads the
// wide command line, because `argv` there is in the ANSI code page.
std::vector<std::string> utf8Arguments(int argc, char** argv);

} // namespace nodetool::daemon::transport
