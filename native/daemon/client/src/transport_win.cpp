#include "transport_platform.h"

#if defined(_WIN32)

#include "nodetool/daemon/transport_win.h"

#include <aclapi.h>
#include <shellapi.h>
#include <io.h>
#include <process.h>

#include <algorithm>
#include <array>
#include <clocale>
#include <cstring>
#include <memory>
#include <system_error>
#include <utility>
#include <vector>

// The named pipe transport of daemon.md 4.1.
//
// A pipe has no readiness call, so each pipe end keeps one overlapped read
// and at most one overlapped write, each with its own buffer. recvSome hands
// out the bytes of a read that has ended and starts the next one. sendSome
// copies into the write buffer and starts the write. pollStreams waits for
// the event that those operations signal.
namespace nodetool::daemon::transport {
namespace fs = std::filesystem;

using win::lastError;
using win::UserSecurity;
using win::Win;

namespace win {

Error lastError(Errc code, const std::string& what, DWORD err) {
    return Error{code, what + ": " + std::system_category().message(static_cast<int>(err)), {}};
}

Result<std::unique_ptr<UserSecurity>> UserSecurity::make() {
    auto out = std::make_unique<UserSecurity>();
    HANDLE raw = nullptr;
    if (OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &raw) == 0) {
        return lastError(Errc::Internal, "OpenProcessToken", GetLastError());
    }
    const Win token(raw);
    DWORD size = 0;
    (void)GetTokenInformation(token.get(), TokenUser, nullptr, 0, &size);
    if (size == 0) return lastError(Errc::Internal, "GetTokenInformation", GetLastError());
    out->m_user.resize(size);
    if (GetTokenInformation(token.get(), TokenUser, out->m_user.data(), size, &size) == 0) {
        return lastError(Errc::Internal, "GetTokenInformation", GetLastError());
    }
    const PSID user = out->sid();
    const DWORD aclBytes = static_cast<DWORD>(sizeof(ACL) + sizeof(ACCESS_ALLOWED_ACE) - sizeof(DWORD)) + GetLengthSid(user);
    out->m_acl.resize(aclBytes);
    // NOLINTNEXTLINE(cppcoreguidelines-pro-type-reinterpret-cast): the ACL layout of the buffer
    const auto acl = reinterpret_cast<PACL>(out->m_acl.data());
    if (InitializeAcl(acl, aclBytes, ACL_REVISION) == 0 || AddAccessAllowedAce(acl, ACL_REVISION, GENERIC_ALL, user) == 0 ||
        InitializeSecurityDescriptor(&out->m_descriptor, SECURITY_DESCRIPTOR_REVISION) == 0 ||
        SetSecurityDescriptorDacl(&out->m_descriptor, TRUE, acl, FALSE) == 0 ||
        // An elevated process owns new objects as the Administrators group
        // by default. The client's owner check needs the user.
        SetSecurityDescriptorOwner(&out->m_descriptor, user, FALSE) == 0) {
        return lastError(Errc::Internal, "cannot build the pipe security descriptor", GetLastError());
    }
    out->m_attributes.nLength = sizeof(SECURITY_ATTRIBUTES);
    out->m_attributes.lpSecurityDescriptor = &out->m_descriptor;
    out->m_attributes.bInheritHandle = FALSE;
    return Result<std::unique_ptr<UserSecurity>>(std::move(out));
}

PSID UserSecurity::sid() const noexcept {
    // NOLINTNEXTLINE(cppcoreguidelines-pro-type-reinterpret-cast): the TOKEN_USER layout of the buffer
    return reinterpret_cast<const TOKEN_USER*>(m_user.data())->User.Sid;
}

Result<bool> UserSecurity::owns(HANDLE handle, bool file) const {
    PSID owner = nullptr;
    PSECURITY_DESCRIPTOR descriptor = nullptr;
    const DWORD rc = GetSecurityInfo(handle, file ? SE_FILE_OBJECT : SE_KERNEL_OBJECT, OWNER_SECURITY_INFORMATION, &owner, nullptr,
                                     nullptr, nullptr, &descriptor);
    if (rc != ERROR_SUCCESS) return lastError(Errc::Unauthorized, "cannot read the owner", rc);
    const bool mine = owner != nullptr && EqualSid(owner, sid()) != 0;
    (void)LocalFree(descriptor);
    return mine;
}

std::wstring quoteArgument(const std::wstring& text) {
    if (!text.empty() && text.find_first_of(L" \t\n\v\"") == std::wstring::npos) return text;
    std::wstring out = L"\"";
    std::size_t backslashes = 0;
    for (const wchar_t c : text) {
        if (c == L'\\') {
            ++backslashes;
            continue;
        }
        // Backslashes before a quote are doubled, and the quote is escaped.
        out.append(c == L'"' ? backslashes * 2 + 1 : backslashes, L'\\');
        out.push_back(c);
        backslashes = 0;
    }
    out.append(backslashes * 2, L'\\');
    out.push_back(L'"');
    return out;
}

} // namespace win

namespace {

constexpr DWORD kPipeBufferBytes = 65536;
// A queued goodbye gets this long to leave a pipe end that closes.
constexpr DWORD kCloseWriteGraceMs = 100;
// The wait of a blocking call wakes at least this often, so a signal that an
// operation of another stream took from a shared event costs one slice.
constexpr DWORD kWaitSliceMs = 50;

enum class Kind : std::uint8_t { Wake, Listener, Pipe };
enum class ReadState : std::uint8_t { Idle, Pending, Ready, Eof, Failed };

} // namespace

// One wake event, one pipe listener or one pipe end.
// Thread affinity: the thread that owns the Fd. The one exception is the
// handle of a Wake stream, which wake() reads from any thread: it never
// changes after makeWakePipe.
class Stream {
public:
    explicit Stream(Kind kind) : kind(kind) {}
    Stream(const Stream&) = delete;
    Stream& operator=(const Stream&) = delete;

    const Kind kind;
    // Wake: the manual-reset event. Listener: the free instance. Pipe: the pipe end.
    Win handle;
    // The auto-reset event every overlapped operation of this stream signals.
    // Shared by a listener and the pipe ends it accepted, so a loop waits on
    // one handle for all of them. A pipe end can outlive its listener, which
    // closes first in a drain, so neither can own the event alone.
    std::shared_ptr<Win> activity;

    // Pipe.
    OVERLAPPED readOp{};
    std::vector<std::byte> readBuffer;
    std::size_t readSize = 0;
    std::size_t readOffset = 0;
    ReadState read = ReadState::Idle;
    OVERLAPPED writeOp{};
    std::vector<std::byte> writeBuffer;
    bool writePending = false;
    bool writeFailed = false;
    std::chrono::milliseconds timeout{0};

    // Listener.
    std::wstring name;
    std::unique_ptr<UserSecurity> security;
    OVERLAPPED connectOp{};
    bool connectPending = false;
    bool connected = false;
};

namespace {

void finishRead(Stream& s, DWORD count, DWORD err) noexcept {
    if (err == ERROR_SUCCESS) {
        s.readSize = count;
        s.readOffset = 0;
        // A read of no bytes carries nothing: the next poll starts another.
        s.read = count > 0 ? ReadState::Ready : ReadState::Idle;
    } else if (err == ERROR_BROKEN_PIPE || err == ERROR_PIPE_NOT_CONNECTED || err == ERROR_HANDLE_EOF || err == ERROR_NO_DATA) {
        s.read = ReadState::Eof;
    } else {
        s.read = ReadState::Failed;
    }
}

void startRead(Stream& s) noexcept {
    if (s.read != ReadState::Idle) return;
    s.readOp = OVERLAPPED{};
    s.readOp.hEvent = s.activity->get();
    DWORD count = 0;
    if (ReadFile(s.handle.get(), s.readBuffer.data(), static_cast<DWORD>(s.readBuffer.size()), &count, &s.readOp) != 0) {
        finishRead(s, count, ERROR_SUCCESS);
        return;
    }
    const DWORD err = GetLastError();
    if (err == ERROR_IO_PENDING) s.read = ReadState::Pending;
    else finishRead(s, 0, err);
}

void settleRead(Stream& s) noexcept {
    if (s.read != ReadState::Pending || !HasOverlappedIoCompleted(&s.readOp)) return;
    DWORD count = 0;
    if (GetOverlappedResult(s.handle.get(), &s.readOp, &count, FALSE) != 0) {
        finishRead(s, count, ERROR_SUCCESS);
        return;
    }
    const DWORD err = GetLastError();
    if (err != ERROR_IO_INCOMPLETE) finishRead(s, 0, err);
}

void settleWrite(Stream& s) noexcept {
    if (!s.writePending || !HasOverlappedIoCompleted(&s.writeOp)) return;
    DWORD count = 0;
    if (GetOverlappedResult(s.handle.get(), &s.writeOp, &count, FALSE) == 0) {
        if (GetLastError() == ERROR_IO_INCOMPLETE) return;
        s.writeFailed = true;
    }
    s.writePending = false;
}

Win createInstance(Stream& listener, bool first) noexcept {
    const DWORD open = PIPE_ACCESS_DUPLEX | FILE_FLAG_OVERLAPPED | (first ? FILE_FLAG_FIRST_PIPE_INSTANCE : 0U);
    return Win(CreateNamedPipeW(listener.name.c_str(), open,
                                PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS,
                                PIPE_UNLIMITED_INSTANCES, kPipeBufferBytes, kPipeBufferBytes, 0, listener.security->attributes()));
}

// Starts the wait for a client on the free instance. An instance that cannot
// wait is replaced, and the new one exists before the old one closes, so the
// pipe name never loses its last instance.
void armListener(Stream& l) noexcept {
    if (l.connected || l.connectPending) return;
    if (!l.handle.valid()) {
        l.handle = createInstance(l, false);
        if (!l.handle.valid()) return;
    }
    l.connectOp = OVERLAPPED{};
    l.connectOp.hEvent = l.activity->get();
    if (ConnectNamedPipe(l.handle.get(), &l.connectOp) != 0) {
        l.connected = true;
        return;
    }
    switch (GetLastError()) {
    case ERROR_IO_PENDING: l.connectPending = true; break;
    case ERROR_PIPE_CONNECTED: l.connected = true; break;
    // A client connected and left. The instance goes to accept, which reads its end.
    case ERROR_NO_DATA: l.connected = true; break;
    default: l.handle = createInstance(l, false); break;
    }
}

void settleConnect(Stream& l) noexcept {
    if (!l.connectPending || !HasOverlappedIoCompleted(&l.connectOp)) return;
    DWORD count = 0;
    if (GetOverlappedResult(l.handle.get(), &l.connectOp, &count, FALSE) != 0) {
        l.connectPending = false;
        l.connected = true;
        return;
    }
    if (GetLastError() == ERROR_IO_INCOMPLETE) return;
    l.connectPending = false;
    l.handle = createInstance(l, false);
}

std::unique_ptr<Stream> makePipeEnd(Win pipe, std::shared_ptr<Win> activity) {
    auto stream = std::make_unique<Stream>(Kind::Pipe);
    stream->handle = std::move(pipe);
    stream->activity = std::move(activity);
    stream->readBuffer.resize(kPipeBufferBytes);
    stream->writeBuffer.resize(kPipeBufferBytes);
    return stream;
}

Result<std::shared_ptr<Win>> makeActivityEvent() {
    Win event(CreateEventW(nullptr, FALSE, FALSE, nullptr));
    if (!event.valid()) return lastError(Errc::Internal, "CreateEvent", GetLastError());
    return Result<std::shared_ptr<Win>>(std::make_shared<Win>(std::move(event)));
}

// Waits until `op` has ended. The event can carry the signal of another
// operation, so the wait is in slices and the test is the operation's state.
void awaitCompletion(const OVERLAPPED& op, HANDLE event) noexcept {
    while (!HasOverlappedIoCompleted(&op)) (void)WaitForSingleObject(event, 10);
}

// The two stages of 11.1. Stage 1 cancels what is pending. Stage 2 waits for
// each completion, the aborted ones included, and only then frees the
// OVERLAPPED blocks and the buffers the kernel wrote to.
void closeStream(std::unique_ptr<Stream> stream) noexcept {
    Stream& s = *stream;
    if (s.kind == Kind::Wake) return;
    const HANDLE event = s.activity->get();
    if (s.writePending) {
        // A goodbye that waits for room in the pipe gets a short time to leave.
        const ULONGLONG until = GetTickCount64() + kCloseWriteGraceMs;
        while (!HasOverlappedIoCompleted(&s.writeOp) && GetTickCount64() < until) (void)WaitForSingleObject(event, 5);
    }
    const bool readPending = s.read == ReadState::Pending;
    if (readPending || s.writePending || s.connectPending) (void)CancelIoEx(s.handle.get(), nullptr);
    if (readPending) awaitCompletion(s.readOp, event);
    if (s.writePending) awaitCompletion(s.writeOp, event);
    if (s.connectPending) awaitCompletion(s.connectOp, event);
}

std::chrono::steady_clock::time_point deadlineOf(const Stream& s) noexcept {
    if (s.timeout.count() <= 0) return std::chrono::steady_clock::time_point::max();
    return std::chrono::steady_clock::now() + s.timeout;
}

} // namespace

void Fd::reset(Handle fd) noexcept {
    // Adopts the stream this Fd owns. Stream objects only come from the make
    // functions of this file, which release them into an Fd.
    if (m_fd != nullptr) closeStream(std::unique_ptr<Stream>(m_fd));
    m_fd = fd;
}

Result<WakePipe> makeWakePipe() {
    auto read = std::make_unique<Stream>(Kind::Wake);
    read->handle = Win(CreateEventW(nullptr, TRUE, FALSE, nullptr));
    if (!read->handle.valid()) return lastError(Errc::Internal, "CreateEvent", GetLastError());
    HANDLE copy = nullptr;
    if (DuplicateHandle(GetCurrentProcess(), read->handle.get(), GetCurrentProcess(), &copy, 0, FALSE, DUPLICATE_SAME_ACCESS) == 0) {
        return lastError(Errc::Internal, "DuplicateHandle", GetLastError());
    }
    auto write = std::make_unique<Stream>(Kind::Wake);
    write->handle = Win(copy);
    WakePipe out;
    out.read = Fd(read.release());
    out.write = Fd(write.release());
    return Result<WakePipe>(std::move(out));
}

void wake(Handle writeEnd) noexcept {
    if (writeEnd != nullptr) (void)SetEvent(writeEnd->handle.get());
}

void drainWake(Handle readEnd) noexcept {
    if (readEnd != nullptr) (void)ResetEvent(readEnd->handle.get());
}

Result<void> detail::fillEndpointAddress(Endpoint& endpoint) {
    auto sid = wire::currentUserSid();
    if (!sid) return sid.error();
    endpoint.socketDir.clear();
    endpoint.socket = fs::path(wire::pipeName(wire::endpointKey(endpoint.identity, sid.value())));
    return {};
}

Result<void> checkEndpointDir(const fs::path& /*dir*/, bool /*create*/) { return {}; }

Result<Fd> connectEndpoint(const Endpoint& endpoint) {
    const std::wstring name = endpoint.socket.wstring();
    const std::string shown = wire::pathUtf8(endpoint.socket);
    Win pipe;
    // Rule 2 of 4.1: while every instance is taken, wait for a free one and
    // open again, until 2 s have passed. Another client can take the instance
    // between the wait and the open, so one wait is not enough.
    const ULONGLONG deadline = GetTickCount64() + 2000;
    while (!pipe.valid()) {
        // Rule 1 of 4.1: the server may identify this client and may not act as it.
        pipe = Win(CreateFileW(name.c_str(), GENERIC_READ | GENERIC_WRITE, 0, nullptr, OPEN_EXISTING,
                               FILE_FLAG_OVERLAPPED | SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION, nullptr));
        if (pipe.valid()) break;
        const DWORD err = GetLastError();
        if (err == ERROR_FILE_NOT_FOUND) return Error{Errc::NotFound, "no daemon listens at " + shown, {}};
        if (err != ERROR_PIPE_BUSY) return lastError(Errc::Offline, "open " + shown, err);
        const ULONGLONG now = GetTickCount64();
        if (now >= deadline) return Error{Errc::Offline, "every instance of " + shown + " is busy", "pipe_busy", true};
        if (WaitNamedPipeW(name.c_str(), static_cast<DWORD>(deadline - now)) == 0) {
            const DWORD waitErr = GetLastError();
            if (waitErr == ERROR_FILE_NOT_FOUND) return Error{Errc::NotFound, "no daemon listens at " + shown, {}};
            // ERROR_SEM_TIMEOUT: the time is over, and the check above ends the loop.
            if (waitErr != ERROR_SEM_TIMEOUT) return lastError(Errc::Offline, "wait for " + shown, waitErr);
        }
    }
    if (GetFileType(pipe.get()) != FILE_TYPE_PIPE) return Error{Errc::Unauthorized, shown + " is not a pipe", "pipe_owner"};

    // Rule 3: the pipe's owner is the current user, or the handle closes.
    auto security = UserSecurity::make();
    if (!security) return security.error();
    auto mine = security.value()->owns(pipe.get(), false);
    if (!mine) return mine.error();
    if (!mine.value()) return Error{Errc::Unauthorized, "the daemon pipe belongs to another user", "pipe_owner"};

    auto activity = makeActivityEvent();
    if (!activity) return activity.error();
    return Result<Fd>(Fd(makePipeEnd(std::move(pipe), std::move(activity).value()).release()));
}

Result<Fd> listenEndpoint(const Endpoint& endpoint) {
    auto security = UserSecurity::make();
    if (!security) return security.error();
    auto activity = makeActivityEvent();
    if (!activity) return activity.error();
    auto listener = std::make_unique<Stream>(Kind::Listener);
    listener->name = endpoint.socket.wstring();
    listener->security = std::move(security).value();
    listener->activity = std::move(activity).value();
    // The caller holds writer.lock, so the daemon that had this name has ended.
    // A client of it can still hold its end of a dead instance for a moment,
    // which keeps the name. The first instance waits for that, for up to 2 s.
    DWORD err = ERROR_SUCCESS;
    for (int attempt = 0; attempt < 40; ++attempt) {
        listener->handle = createInstance(*listener, true);
        if (listener->handle.valid()) break;
        err = GetLastError();
        if (err != ERROR_ACCESS_DENIED) break;
        Sleep(50);
    }
    if (!listener->handle.valid()) return lastError(Errc::Internal, "create " + wire::pathUtf8(endpoint.socket), err);
    armListener(*listener);
    return Result<Fd>(Fd(listener.release()));
}

Fd acceptStream(Handle listener) noexcept {
    if (listener == nullptr || listener->kind != Kind::Listener) return {};
    Stream& l = *listener;
    settleConnect(l);
    if (!l.connected) return {};
    try {
        // The next free instance exists before this one leaves the listener.
        Win fresh = createInstance(l, false);
        auto pipe = makePipeEnd(std::move(l.handle), l.activity);
        l.handle = std::move(fresh);
        l.connected = false;
        armListener(l);
        return Fd(pipe.release());
    } catch (...) {
        return {};
    }
}

void removeEndpoint(const Endpoint& /*endpoint*/) noexcept {}

long peerPid(Handle fd) noexcept {
    ULONG pid = 0;
    if (fd == nullptr || fd->kind != Kind::Pipe || GetNamedPipeClientProcessId(fd->handle.get(), &pid) == 0) return 0;
    return static_cast<long>(pid);
}

int pollStreams(std::span<PollItem> items, int timeoutMs) noexcept {
    const ULONGLONG started = GetTickCount64();
    while (true) {
        // Pass 1 starts what is missing. The start of an operation resets the
        // shared event, so no state is read before every start is done.
        for (PollItem& item : items) {
            item.revents = 0;
            if (item.fd == nullptr || !pollHas(item.events, kPollIn)) continue;
            if (item.fd->kind == Kind::Pipe) startRead(*item.fd);
            else if (item.fd->kind == Kind::Listener) armListener(*item.fd);
        }
        // Pass 2 reads the states. An operation that ends after its test here signals the event.
        int ready = 0;
        for (PollItem& item : items) {
            if (item.fd == nullptr) continue;
            Stream& s = *item.fd;
            short events = 0;
            switch (s.kind) {
            case Kind::Wake:
                if (pollHas(item.events, kPollIn) && WaitForSingleObject(s.handle.get(), 0) == WAIT_OBJECT_0) events = kPollIn;
                break;
            case Kind::Listener:
                settleConnect(s);
                if (pollHas(item.events, kPollIn) && s.connected) events = kPollIn;
                break;
            case Kind::Pipe:
                settleRead(s);
                settleWrite(s);
                if (pollHas(item.events, kPollIn) && s.read != ReadState::Idle && s.read != ReadState::Pending) events = kPollIn;
                if (pollHas(item.events, kPollOut) && !s.writePending) events = pollWith(events, kPollOut);
                if (s.writeFailed) events = pollWith(events, kPollErr);
                break;
            }
            item.revents = events;
            if (events != 0) ++ready;
        }
        if (ready > 0 || timeoutMs == 0) return ready;

        DWORD wait = INFINITE;
        if (timeoutMs > 0) {
            const ULONGLONG elapsed = GetTickCount64() - started;
            if (elapsed >= static_cast<ULONGLONG>(timeoutMs)) return 0;
            wait = static_cast<DWORD>(static_cast<ULONGLONG>(timeoutMs) - elapsed);
        }
        std::array<HANDLE, MAXIMUM_WAIT_OBJECTS> handles{};
        DWORD count = 0;
        bool all = true;
        for (const PollItem& item : items) {
            if (item.fd == nullptr) continue;
            const HANDLE handle = item.fd->kind == Kind::Wake ? item.fd->handle.get() : item.fd->activity->get();
            if (std::find(handles.begin(), handles.begin() + count, handle) != handles.begin() + count) continue;
            if (count == handles.size()) {
                all = false;
                break;
            }
            handles[count++] = handle;
        }
        if (count == 0) {
            Sleep(wait == INFINITE ? kWaitSliceMs : wait);
            continue;
        }
        // More events than one wait takes: the wait is short, and the next pass reads every state.
        if (!all) wait = std::min<DWORD>(wait, 10);
        if (WaitForMultipleObjects(count, handles.data(), FALSE, wait) == WAIT_FAILED) return -1;
    }
}

std::ptrdiff_t sendSome(Handle fd, std::span<const std::byte> bytes) noexcept {
    if (fd == nullptr || fd->kind != Kind::Pipe) return kIoBroken;
    Stream& s = *fd;
    settleWrite(s);
    if (s.writeFailed) return kIoBroken;
    if (s.writePending) return kIoWouldBlock;
    if (bytes.empty()) return 0;
    const std::size_t count = std::min(bytes.size(), s.writeBuffer.size());
    std::memcpy(s.writeBuffer.data(), bytes.data(), count);
    s.writeOp = OVERLAPPED{};
    s.writeOp.hEvent = s.activity->get();
    DWORD written = 0;
    if (WriteFile(s.handle.get(), s.writeBuffer.data(), static_cast<DWORD>(count), &written, &s.writeOp) != 0) {
        return static_cast<std::ptrdiff_t>(count);
    }
    if (GetLastError() == ERROR_IO_PENDING) {
        // The write owns the buffer until it ends. The bytes count as taken.
        s.writePending = true;
        return static_cast<std::ptrdiff_t>(count);
    }
    s.writeFailed = true;
    return kIoBroken;
}

std::ptrdiff_t recvSome(Handle fd, std::span<std::byte> bytes) noexcept {
    if (fd == nullptr || fd->kind != Kind::Pipe || bytes.empty()) return kIoBroken;
    Stream& s = *fd;
    settleRead(s);
    startRead(s);
    switch (s.read) {
    case ReadState::Ready: {
        const std::size_t count = std::min(bytes.size(), s.readSize - s.readOffset);
        std::memcpy(bytes.data(), s.readBuffer.data() + s.readOffset, count);
        s.readOffset += count;
        if (s.readOffset == s.readSize) {
            // Leave the stream Idle rather than eagerly issuing a new overlapped ReadFile here:
            // callers such as discovery::handshakeDetailed run on a temporary thread that hands the
            // pipe off to Client's IO thread and exits, which would otherwise cancel the pending IRP
            // with ERROR_OPERATION_ABORTED. pollStreams and the next recvSome start the read on the
            // owning IO thread instead.
            s.read = ReadState::Idle;
        }
        return static_cast<std::ptrdiff_t>(count);
    }
    case ReadState::Eof: return 0;
    case ReadState::Failed: return kIoBroken;
    // A pipe whose write failed is broken, also when its read still waits.
    default: return s.writeFailed ? kIoBroken : kIoWouldBlock;
    }
}

void shutdownWrite(Handle /*fd*/) noexcept {}

void setIoTimeout(Handle fd, std::chrono::milliseconds timeout) noexcept {
    if (fd != nullptr) fd->timeout = timeout;
}

Result<void> writeAll(Handle fd, std::span<const std::byte> bytes) {
    if (fd == nullptr || fd->kind != Kind::Pipe) return Error{Errc::Offline, "the stream is closed", {}};
    Stream& s = *fd;
    const auto deadline = deadlineOf(s);
    std::size_t done = 0;
    // The last chunk has also left when this returns.
    while (done < bytes.size() || s.writePending) {
        const std::ptrdiff_t n = done < bytes.size() ? sendSome(fd, bytes.subspan(done)) : kIoWouldBlock;
        if (n == kIoBroken) return Error{Errc::Offline, "the pipe is closed", {}};
        if (n > 0) {
            done += static_cast<std::size_t>(n);
            continue;
        }
        settleWrite(s);
        if (s.writeFailed) return Error{Errc::Offline, "the pipe is closed", {}};
        if (!s.writePending) continue;
        if (std::chrono::steady_clock::now() >= deadline) return Error{Errc::Offline, "the pipe write timed out", {}};
        (void)WaitForSingleObject(s.activity->get(), kWaitSliceMs);
    }
    return {};
}

std::ptrdiff_t recvWait(Handle fd, std::span<std::byte> bytes) noexcept {
    if (fd == nullptr || fd->kind != Kind::Pipe) return kIoBroken;
    const auto deadline = deadlineOf(*fd);
    while (true) {
        const std::ptrdiff_t n = recvSome(fd, bytes);
        if (n != kIoWouldBlock) return n;
        if (std::chrono::steady_clock::now() >= deadline) return kIoWouldBlock;
        (void)WaitForSingleObject(fd->activity->get(), kWaitSliceMs);
    }
}

Result<void> setNonBlocking(Handle /*fd*/) { return {}; }

Result<void> writeAllFile(int fd, std::string_view text) {
    std::size_t done = 0;
    while (done < text.size()) {
        const int n = _write(fd, text.data() + done, static_cast<unsigned>(std::min<std::size_t>(text.size() - done, 1U << 20U)));
        if (n <= 0) return Error{Errc::Internal, "write failed", {}};
        done += static_cast<std::size_t>(n);
    }
    return {};
}

void closeFile(int fd) noexcept {
    if (fd >= 0) (void)_close(fd);
}

fs::path selfExecutable() {
    std::wstring buffer(MAX_PATH, L'\0');
    while (true) {
        const DWORD size = GetModuleFileNameW(nullptr, buffer.data(), static_cast<DWORD>(buffer.size()));
        if (size == 0) return {};
        if (size < buffer.size()) {
            buffer.resize(size);
            return fs::path(buffer);
        }
        buffer.resize(buffer.size() * 2);
    }
}

std::int64_t selfPid() noexcept { return static_cast<std::int64_t>(GetCurrentProcessId()); }

bool processGone(std::int64_t pid) noexcept {
    if (pid <= 0) return true;
    const Win process(OpenProcess(SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION, FALSE, static_cast<DWORD>(pid)));
    // A process of another user refuses the open and counts as present.
    if (!process.valid()) return GetLastError() == ERROR_INVALID_PARAMETER;
    return WaitForSingleObject(process.get(), 0) == WAIT_OBJECT_0;
}

void ignoreBrokenPipeSignal() noexcept {}

// LC_CTYPE alone: the number formats of the C library stay those of the "C" locale.
void useUtf8Paths() noexcept { (void)std::setlocale(LC_CTYPE, ".UTF-8"); }

std::vector<std::string> utf8Arguments(int /*argc*/, char** /*argv*/) {
    int count = 0;
    // Owns the array CommandLineToArgvW allocates.
    struct LocalRelease {
        void operator()(LPWSTR* list) const noexcept { (void)LocalFree(list); }
    };
    const std::unique_ptr<LPWSTR, LocalRelease> list(CommandLineToArgvW(GetCommandLineW(), &count));
    std::vector<std::string> out;
    if (!list) return out;
    for (int i = 0; i < count; ++i) out.push_back(wire::pathUtf8(fs::path(list.get()[i])));
    return out;
}

} // namespace nodetool::daemon::transport

#endif
