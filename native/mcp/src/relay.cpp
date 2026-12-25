#include "nodetool/mcp/relay.h"

#include "nodetool/mcp/commands.h"

#include "nodetool/daemon/wire/paths.h"

#include <algorithm>
#include <array>
#include <cerrno>
#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <deque>
#include <limits>
#include <map>
#include <memory>
#include <mutex>
#include <optional>
#include <span>
#include <string_view>
#include <thread>
#include <utility>
#include <variant>
#include <vector>

#if defined(_WIN32)
#ifndef NOMINMAX
#define NOMINMAX
#endif
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>
#include <fcntl.h>
#include <io.h>
#else
#include <fcntl.h>
#include <poll.h>
#include <sys/stat.h>
#include <unistd.h>
#endif

#if defined(__APPLE__)
#include <malloc/malloc.h>
#elif defined(__GLIBC__)
#include <malloc.h>
#endif

namespace nodetool::mcp {
namespace transport = daemon::transport;
using Clock = std::chrono::steady_clock;

namespace {

constexpr std::string_view kInitId = "relay-initialize";
constexpr std::string_view kListChanged = "notifications/tools/list_changed";
constexpr std::string_view kClosed = "The app closed before the call finished. Open it again, then retry.";
constexpr std::string_view kOversizedReply = "The app sent a response that exceeds the maximum allowed size.";

// Bounds unread input buffered between readLoop and the relay thread so a slow
// consumer applies kernel pipe backpressure to stdin instead of growing RSS.
constexpr std::size_t kMaxInboxBytes = std::size_t{8} * 1024 * 1024;
constexpr std::size_t kMaxOutputQueuedBytes = LocalServer::kMaxQueuedBytes;
constexpr std::size_t kOutCompactThreshold = 65536;
constexpr std::size_t kPopBatchLines = 256;
constexpr std::size_t kPopBatchBytes = std::size_t{256} * 1024;
constexpr std::size_t kReclaimHeapThreshold = std::size_t{1} << 20U;
constexpr auto kStdoutStallTimeout = std::chrono::seconds(10);
constexpr auto kEofStdoutStallTimeout = std::chrono::milliseconds(250);
constexpr auto kEofDrainGrace = std::chrono::milliseconds(1500);
constexpr auto kAppsCacheTtl = std::chrono::milliseconds(500);
constexpr auto kAppConnectTimeout = std::chrono::milliseconds(1500);
#if defined(_WIN32)
constexpr std::size_t kWinWriteChunkBytes = 16384;
// Maximum synchronous WriteFile size on a Windows pipe so even the first write
// hitting a full pipe observes forward progress well inside kEofStdoutStallTimeout
// (e.g., 16 B / 40 ms drains 64 B in 160 ms < 250 ms, then adapts down to 16 B).
constexpr std::size_t kWinPipeWriteChunkBytes = 64;
constexpr std::size_t kWinMinPipeWriteChunkBytes = 16;
constexpr std::size_t kWinOutputBackpressureBytes = 65536;
#else
constexpr std::size_t kNoIndex = std::numeric_limits<std::size_t>::max();
#endif

void reclaimLargeHeap() noexcept {
#if defined(__APPLE__)
    (void)::malloc_zone_pressure_relief(nullptr, 0);
#elif defined(__GLIBC__)
    (void)::malloc_trim(0);
#endif
}

void resetOutBuffer(std::string& out, std::size_t& sent) {
    sent = 0;
    if (out.capacity() > kOutCompactThreshold) {
        std::string().swap(out);
    } else {
        out.clear();
    }
}

void compactOutBuffer(std::string& out, std::size_t& sent) {
    if (sent == out.size()) {
        resetOutBuffer(out, sent);
    } else if (sent >= kOutCompactThreshold) {
        out.erase(0, sent);
        sent = 0;
    }
}

void clampTimeoutMs(int& timeoutMs, int candidateMs) noexcept {
    if (candidateMs < 0) candidateMs = 0;
    if (timeoutMs < 0 || candidateMs < timeoutMs) timeoutMs = candidateMs;
}

int msUntil(Clock::time_point now, Clock::time_point deadline) noexcept {
    if (now >= deadline) return 0;
    const auto ms = std::chrono::duration_cast<std::chrono::milliseconds>(deadline - now).count();
    return static_cast<int>(std::min<std::int64_t>(ms + 1, 60000));
}

// Overflow-safe stall comparison in milliseconds so arbitrarily large options
// (including std::chrono::milliseconds::max()) never overflow steady_clock::duration
// or time_point addition (ASTRA-R4-CORE-14).
bool stallLimitReached(Clock::time_point now, Clock::time_point base, std::chrono::milliseconds limit) noexcept {
    if (now <= base) return false;
    return std::chrono::duration_cast<std::chrono::milliseconds>(now - base) >= limit;
}

int remainingFromLimitMs(Clock::time_point now, Clock::time_point base, std::chrono::milliseconds limit) noexcept {
    if (now <= base) {
        return static_cast<int>(std::min<std::int64_t>(limit.count(), 60000));
    }
    const auto elapsed = std::chrono::duration_cast<std::chrono::milliseconds>(now - base);
    if (elapsed >= limit) return 0;
    const std::int64_t remaining = (limit - elapsed).count();
    if (remaining >= 60000) return 60000;
    return static_cast<int>(remaining + 1);
}

#if defined(_WIN32)
// Owns one Win32 HANDLE (rule 6). One owning thread.
class WinHandle {
public:
    WinHandle() noexcept = default;
    explicit WinHandle(HANDLE handle) noexcept : m_handle(handle) {}
    ~WinHandle() { reset(); }
    WinHandle(const WinHandle&) = delete;
    WinHandle& operator=(const WinHandle&) = delete;
    WinHandle(WinHandle&& other) noexcept : m_handle(std::exchange(other.m_handle, nullptr)) {}
    WinHandle& operator=(WinHandle&& other) noexcept {
        if (this != &other) reset(std::exchange(other.m_handle, nullptr));
        return *this;
    }
    void reset(HANDLE handle = nullptr) noexcept {
        if (valid()) (void)::CloseHandle(m_handle);
        m_handle = handle;
    }
    HANDLE get() const noexcept { return m_handle; }
    bool valid() const noexcept { return m_handle != nullptr && m_handle != INVALID_HANDLE_VALUE; }

private:
    HANDLE m_handle = nullptr;
};

HANDLE borrowedHandleForFd(int fd) noexcept {
    if (fd < 0) return INVALID_HANDLE_VALUE;
    const intptr_t raw = ::_get_osfhandle(fd);
    if (raw == -1 || raw == 0) return INVALID_HANDLE_VALUE;
    // NOLINTNEXTLINE(performance-no-int-to-ptr): _get_osfhandle returns a HANDLE as intptr_t
    return reinterpret_cast<HANDLE>(raw);
}

WinHandle duplicateCurrentThreadHandle() noexcept {
    HANDLE duplicated = nullptr;
    if (::DuplicateHandle(::GetCurrentProcess(), ::GetCurrentThread(), ::GetCurrentProcess(), &duplicated, 0, FALSE,
                          DUPLICATE_SAME_ACCESS) == 0) {
        return {};
    }
    return WinHandle(duplicated);
}
#else
std::ptrdiff_t readInput(int fd, std::span<char> buffer) {
    while (true) {
        const ssize_t n = ::read(fd, buffer.data(), buffer.size());
        if (n < 0 && errno == EINTR) continue;
        return n;
    }
}

void drainSignalFd(int fd) noexcept {
    if (fd < 0) return;
    std::array<char, 64> buf{};
    while (true) {
        pollfd pfd{fd, POLLIN, 0};
        if (::poll(&pfd, 1, 0) <= 0 || !transport::pollHas(pfd.revents, transport::kPollIn)) return;
        if (::read(fd, buf.data(), buf.size()) <= 0) return;
    }
}

bool inputPeerClosed(int fd) noexcept {
    if (fd < 0) return false;
    pollfd pfd{fd, POLLIN, 0};
    const int ready = ::poll(&pfd, 1, 0);
    return ready > 0 &&
           transport::pollHas(pfd.revents, transport::pollWith(transport::pollWith(transport::kPollHup, transport::kPollErr), transport::kPollInvalid));
}
#endif

// Directory modification snapshot used to invalidate the app list cache. Value.
struct DirStamp {
    std::int64_t mtimeSec = 0;
    std::int64_t mtimeNsec = 0;
    std::int64_t ctimeSec = 0;
    std::int64_t ctimeNsec = 0;
    bool valid = false;
    bool operator==(const DirStamp&) const = default;
};

DirStamp currentDirStamp(const std::filesystem::path& dir) {
    if (dir.empty()) return {};
#if defined(_WIN32)
    std::error_code ec;
    const auto t = std::filesystem::last_write_time(dir, ec);
    if (ec) return {};
    return DirStamp{static_cast<std::int64_t>(t.time_since_epoch().count()), 0, 0, 0, true};
#else
    struct stat st {};
    if (::stat(dir.c_str(), &st) != 0) return {};
#if defined(__APPLE__)
    return DirStamp{static_cast<std::int64_t>(st.st_mtimespec.tv_sec),
                    static_cast<std::int64_t>(st.st_mtimespec.tv_nsec),
                    static_cast<std::int64_t>(st.st_ctimespec.tv_sec),
                    static_cast<std::int64_t>(st.st_ctimespec.tv_nsec),
                    true};
#else
    return DirStamp{static_cast<std::int64_t>(st.st_mtim.tv_sec),
                    static_cast<std::int64_t>(st.st_mtim.tv_nsec),
                    static_cast<std::int64_t>(st.st_ctim.tv_sec),
                    static_cast<std::int64_t>(st.st_ctim.tv_nsec),
                    true};
#endif
#endif
}

// The lines the input thread read and async callbacks from local providers
// (such as SidecarTools workers). Thread-safe: `mutex` guards `lines`,
// `queuedBytes`, `tasks`, `ended`, `peerClosed`, `aborted`, `readerStarted`,
// `exited` and `readerThread`. Shared by the relay loop, the joined input
// reader thread and async local completions, because an async provider worker
// (such as SidecarTools) can still invoke a completion callback during teardown
// after runRelay exits.
struct Inbox {
    std::mutex mutex;
    std::condition_variable spaceCv;
    std::condition_variable doneCv;
    std::deque<LineEvent> lines;
    std::size_t queuedBytes = 0;
    std::deque<std::function<void()>> tasks;
    bool ended = false;
#if defined(_WIN32)
    // Set exclusively by readLoop when paused on spaceCv and PeekNamedPipe reports
    // a broken pipe; keeps all synchronous input-handle calls on the reader thread.
    bool peerClosed = false;
#endif
    bool aborted = false;
    bool exited = false;
    // Set once on the relay thread before any worker starts.
    std::thread::id relayThread;
    // Written by the input thread, Windows output worker or async providers;
    // read by the relay loop. Never replaced.
    transport::WakePipe wake;
#if defined(_WIN32)
    bool readerStarted = false;
    // Duplicated handle of the input reader thread for CancelSynchronousIo.
    WinHandle readerThread;
#else
    // Written by StdinReader::stop() on the relay thread, polled alongside
    // stdinFd by readLoop so shutdown always interrupts and joins the reader.
    transport::WakePipe readerCancel;
#endif
#if defined(NODETOOL_MCP_TEST_HOOKS)
    // Immutable after setup on the relay thread before StdinReader starts.
    std::function<void(std::size_t, std::size_t)> onInboxUpdated;
#endif

    void post(std::function<void()> task) {
        {
            const std::lock_guard lock(mutex);
            tasks.push_back(std::move(task));
        }
        transport::wake(wake.write.get());
    }
};

void readLoop(const std::shared_ptr<Inbox>& inbox, int fd) {
    // Reader thread only.
    struct ExitGuard {
        const std::shared_ptr<Inbox>& target;
        explicit ExitGuard(const std::shared_ptr<Inbox>& in) : target(in) {}
        ~ExitGuard() {
            {
                const std::lock_guard lock(target->mutex);
                target->exited = true;
            }
            target->doneCv.notify_all();
        }
        ExitGuard(const ExitGuard&) = delete;
        ExitGuard& operator=(const ExitGuard&) = delete;
    };
    const ExitGuard exitGuard(inbox);

#if defined(_WIN32)
    {
        WinHandle selfThread = duplicateCurrentThreadHandle();
        const std::lock_guard lock(inbox->mutex);
        inbox->readerThread = std::move(selfThread);
        inbox->readerStarted = true;
    }
    inbox->doneCv.notify_all();
    const HANDLE inputHandle = borrowedHandleForFd(fd);
    if (inputHandle == INVALID_HANDLE_VALUE) {
        {
            const std::lock_guard lock(inbox->mutex);
            if (!inbox->aborted) inbox->ended = true;
        }
        transport::wake(inbox->wake.write.get());
        return;
    }
    const bool isPipeInput = (::GetFileType(inputHandle) == FILE_TYPE_PIPE);
#else
    if (fd < 0) {
        {
            const std::lock_guard lock(inbox->mutex);
            if (!inbox->aborted) inbox->ended = true;
        }
        transport::wake(inbox->wake.write.get());
        return;
    }
#endif

    LineReader reader;
    std::array<char, 65536> buffer{};
    while (true) {
        {
            std::unique_lock lock(inbox->mutex);
            while (!inbox->aborted && inbox->queuedBytes >= kMaxInboxBytes) {
#if defined(_WIN32)
                if (isPipeInput && !inbox->peerClosed) {
                    (void)inbox->spaceCv.wait_for(lock, std::chrono::milliseconds(100), [&] {
                        return inbox->aborted || inbox->queuedBytes < kMaxInboxBytes;
                    });
                    if (inbox->aborted) return;
                    if (inbox->queuedBytes >= kMaxInboxBytes) {
                        // Safe on Windows because readLoop is the sole thread touching inputHandle
                        // and no ReadFile is active while parked on spaceCv (ASTRA-R3-CORE-18).
                        lock.unlock();
                        DWORD available = 0;
                        const BOOL peekOk = ::PeekNamedPipe(inputHandle, nullptr, 0, nullptr, &available, nullptr);
                        const DWORD peekErr = peekOk != 0 ? ERROR_SUCCESS : ::GetLastError();
                        lock.lock();
                        if (inbox->aborted) return;
                        if (peekOk == 0 &&
                            (peekErr == ERROR_BROKEN_PIPE || peekErr == ERROR_PIPE_NOT_CONNECTED ||
                             peekErr == ERROR_INVALID_HANDLE)) {
                            inbox->peerClosed = true;
                            lock.unlock();
                            transport::wake(inbox->wake.write.get());
                            lock.lock();
                        }
                    }
                    continue;
                }
#endif
                inbox->spaceCv.wait(lock, [&] { return inbox->aborted || inbox->queuedBytes < kMaxInboxBytes; });
            }
            if (inbox->aborted) return;
        }

        std::ptrdiff_t n = 0;
#if defined(_WIN32)
        DWORD bytesRead = 0;
        if (::ReadFile(inputHandle, buffer.data(), static_cast<DWORD>(buffer.size()), &bytesRead, nullptr) != 0) {
            n = static_cast<std::ptrdiff_t>(bytesRead);
        } else {
            const DWORD err = ::GetLastError();
            if (err == ERROR_OPERATION_ABORTED) {
                const std::lock_guard lock(inbox->mutex);
                if (inbox->aborted) return;
            }
            n = 0;
        }
#else
        std::array<pollfd, 2> pfds{{
            {inbox->readerCancel.read.get(), POLLIN, 0},
            {fd, POLLIN, 0},
        }};
        int ready = 0;
        while (true) {
            ready = ::poll(pfds.data(), pfds.size(), -1);
            if (ready < 0 && errno == EINTR) continue;
            break;
        }
        if (ready > 0 && pfds[0].revents != 0) return;
        if (ready < 0) {
            n = 0;
        } else if (pfds[1].revents == 0) {
            continue;
        } else {
            n = readInput(fd, buffer);
        }
#endif

        std::vector<LineEvent> events;
        if (n > 0) events = reader.feedEvents(std::string_view(buffer.data(), static_cast<std::size_t>(n)));
        bool woke = false;
#if defined(NODETOOL_MCP_TEST_HOOKS)
        std::size_t observedBytes = 0;
        std::size_t observedLines = 0;
        bool updatedInbox = false;
#endif
        {
            const std::lock_guard lock(inbox->mutex);
            if (inbox->aborted) return;
            for (auto& event : events) {
                inbox->queuedBytes += event.line.size();
                inbox->lines.push_back(std::move(event));
                woke = true;
#if defined(NODETOOL_MCP_TEST_HOOKS)
                updatedInbox = true;
#endif
            }
#if defined(NODETOOL_MCP_TEST_HOOKS)
            if (updatedInbox) {
                observedBytes = inbox->queuedBytes;
                observedLines = inbox->lines.size();
            }
#endif
            if (n <= 0) {
                inbox->ended = true;
                woke = true;
            }
        }
#if defined(NODETOOL_MCP_TEST_HOOKS)
        if (updatedInbox && inbox->onInboxUpdated) {
            inbox->onInboxUpdated(observedBytes, observedLines);
        }
#endif
        if (woke) transport::wake(inbox->wake.write.get());
        if (n <= 0) return;
    }
}

// Owns the stdin reader thread and guarantees interruptible cancellation and
// join before runRelay returns (rule 13). Relay thread constructs and destroys
// StdinReader; internal thread executes readLoop.
class StdinReader {
public:
    StdinReader(std::shared_ptr<Inbox> inbox, int fd)
        : m_inbox(std::move(inbox))
#if defined(_WIN32)
          ,
          m_fd(fd)
#endif
    {
        std::shared_ptr<Inbox> target = m_inbox;
        m_thread = std::thread([target = std::move(target), fd] { readLoop(target, fd); });
    }
    ~StdinReader() { stop(); }
    StdinReader(const StdinReader&) = delete;
    StdinReader& operator=(const StdinReader&) = delete;

    void stop() noexcept {
        if (!m_thread.joinable()) return;
        try {
            {
                const std::lock_guard lock(m_inbox->mutex);
                m_inbox->aborted = true;
            }
            m_inbox->spaceCv.notify_all();
#if defined(_WIN32)
            {
                std::unique_lock lock(m_inbox->mutex);
                m_inbox->doneCv.wait(lock, [this] { return m_inbox->readerStarted || m_inbox->exited; });
                const HANDLE threadHandle = m_inbox->readerThread.get();
                const HANDLE inputHandle = borrowedHandleForFd(m_fd);
                while (!m_inbox->exited) {
                    if (threadHandle != nullptr) {
                        lock.unlock();
                        (void)::CancelSynchronousIo(threadHandle);
                        lock.lock();
                    } else if (inputHandle != INVALID_HANDLE_VALUE) {
                        lock.unlock();
                        (void)::CancelIoEx(inputHandle, nullptr);
                        lock.lock();
                    }
                    if (m_inbox->exited) break;
                    (void)m_inbox->doneCv.wait_for(lock, std::chrono::milliseconds(5), [this] { return m_inbox->exited; });
                }
            }
#else
            transport::wake(m_inbox->readerCancel.write.get());
#endif
            m_thread.join();
        } catch (...) {  // NOLINT(bugprone-empty-catch): stop/destructor must not throw
        }
    }

private:
    // Shared with readLoop and async local completions; outlives m_thread.
    std::shared_ptr<Inbox> m_inbox;
#if defined(_WIN32)
    int m_fd = -1;
#endif
    std::thread m_thread;
};

// The answers to the client.
// On POSIX: relay thread only; uses O_NONBLOCK with a bounded outbound buffer
// driven by kPollOut and progress-based stall deadlines so a stalled stdout
// pipe never deadlocks the relay loop.
// On Windows: relay thread calls the public API while an owned worker thread
// drains bounded chunks through WriteFile and supports CancelSynchronousIo
// teardown; WinState::mutex guards queue, progress timestamps, failure and
// stop flags.
class OutputTransport : public Transport {
public:
    OutputTransport(int fd, transport::Handle wakeWrite,
                    std::chrono::milliseconds stdoutStallTimeout = kStdoutStallTimeout,
                    std::chrono::milliseconds eofStdoutStallTimeout = kEofStdoutStallTimeout)
        : m_fd(fd),
          m_stdoutStallTimeout(std::max(std::chrono::milliseconds(1), stdoutStallTimeout)),
          m_eofStdoutStallTimeout(std::max(std::chrono::milliseconds(1), eofStdoutStallTimeout)) {
#if defined(_WIN32)
        m_state = std::make_shared<WinState>();
        m_state->outputHandle = borrowedHandleForFd(fd);
        m_state->wakeWrite = wakeWrite;
        if (m_state->outputHandle == INVALID_HANDLE_VALUE) {
            m_state->failed = true;
            return;
        }
        std::shared_ptr<WinState> state = m_state;
        m_worker = std::thread([state = std::move(state)] { writeLoopWin(state); });
#else
        (void)wakeWrite;
        if (m_fd >= 0) {
            const int flags = ::fcntl(m_fd, F_GETFL, 0);
            if (flags >= 0 && (static_cast<unsigned>(flags) & static_cast<unsigned>(O_NONBLOCK)) == 0U) {
                if (::fcntl(m_fd, F_SETFL, static_cast<int>(static_cast<unsigned>(flags) | static_cast<unsigned>(O_NONBLOCK))) == 0) {
                    m_savedFlags = flags;
                }
            }
        }
#endif
    }

    ~OutputTransport() override {
        stop();
#if !defined(_WIN32)
        if (m_savedFlags.has_value() && m_fd >= 0) {
            (void)::fcntl(m_fd, F_SETFL, *m_savedFlags);
        }
#endif
    }

    OutputTransport(const OutputTransport&) = delete;
    OutputTransport& operator=(const OutputTransport&) = delete;

    void send(std::string message) override {
        message.push_back('\n');
#if defined(_WIN32)
        bool overflowed = false;
        {
            const std::lock_guard lock(m_state->mutex);
            if (m_state->failed || m_state->stopping) return;
            const std::size_t pending = m_state->queuedBytes + m_state->inFlightBytes;
            if (pending + message.size() > kMaxOutputQueuedBytes) {
                m_state->failed = true;
                m_state->discarded = true;
                m_state->stopping = true;
                m_state->queue.clear();
                m_state->queuedBytes = 0;
                overflowed = true;
            } else {
                if (pending == 0) {
                    m_state->lastProgress = Clock::now();
                    m_state->eofObservedAt = std::nullopt;
                }
                m_state->queuedBytes += message.size();
                m_state->queue.push_back(std::move(message));
            }
        }
        if (overflowed) {
            stop();
            return;
        }
        m_state->cv.notify_one();
#else
        if (m_failed) return;
        const std::size_t queued = m_out.size() - m_sent;
        if (queued + message.size() > kMaxOutputQueuedBytes) {
            m_failed = true;
            resetOutBuffer(m_out, m_sent);
            return;
        }
        const bool wasEmpty = (queued == 0);
        if (m_out.empty()) {
            m_out = std::move(message);
            m_sent = 0;
        } else {
            m_out.append(message);
        }
        if (wasEmpty) {
            m_lastProgress = Clock::now();
            m_eofObservedAt = std::nullopt;
        }
        flush();
#endif
    }

    void flush() {
#if !defined(_WIN32)
        if (m_failed || m_sent >= m_out.size()) return;
        while (m_sent < m_out.size()) {
            const char* data = m_out.data() + m_sent;
            const std::size_t remaining = m_out.size() - m_sent;
            const ssize_t n = ::write(m_fd, data, remaining);
            if (n > 0) {
                m_sent += static_cast<std::size_t>(n);
                m_lastProgress = Clock::now();
                compactOutBuffer(m_out, m_sent);
                continue;
            }
            if (n < 0 && errno == EINTR) continue;
            if (n < 0 && (errno == EAGAIN || errno == EWOULDBLOCK)) return;
            m_failed = true;
            resetOutBuffer(m_out, m_sent);
            return;
        }
        resetOutBuffer(m_out, m_sent);
        m_eofObservedAt = std::nullopt;
#endif
    }

    bool checkStall(Clock::time_point now, bool stdinClosed) {
#if defined(_WIN32)
        bool stalled = false;
        {
            const std::lock_guard lock(m_state->mutex);
            if (m_state->failed) return true;
            if (m_state->queuedBytes == 0 && m_state->inFlightBytes == 0) {
                m_state->eofObservedAt = std::nullopt;
                return false;
            }
            Clock::time_point base = m_state->lastProgress;
            std::chrono::milliseconds limit = m_stdoutStallTimeout;
            if (stdinClosed) {
                if (!m_state->eofObservedAt.has_value()) m_state->eofObservedAt = now;
                base = std::max(m_state->eofObservedAt.value_or(now), m_state->lastProgress);
                limit = m_eofStdoutStallTimeout;
            }
            if (stallLimitReached(now, base, limit)) {
                m_state->failed = true;
                m_state->discarded = true;
                m_state->stopping = true;
                m_state->queue.clear();
                m_state->queuedBytes = 0;
                stalled = true;
            }
        }
        if (stalled) {
            stop();
            return true;
        }
        return false;
#else
        if (m_failed) return true;
        if (!hasPending()) {
            m_eofObservedAt = std::nullopt;
            return false;
        }
        Clock::time_point base = m_lastProgress;
        std::chrono::milliseconds limit = m_stdoutStallTimeout;
        if (stdinClosed) {
            if (!m_eofObservedAt.has_value()) m_eofObservedAt = now;
            base = std::max(m_eofObservedAt.value_or(now), m_lastProgress);
            limit = m_eofStdoutStallTimeout;
        }
        if (stallLimitReached(now, base, limit)) {
            m_failed = true;
            resetOutBuffer(m_out, m_sent);
            return true;
        }
        return false;
#endif
    }

    int remainingStallMs(Clock::time_point now, bool stdinClosed) const {
#if defined(_WIN32)
        const std::lock_guard lock(m_state->mutex);
        if (m_state->failed || (m_state->queuedBytes == 0 && m_state->inFlightBytes == 0)) return -1;
        Clock::time_point base = m_state->lastProgress;
        std::chrono::milliseconds limit = m_stdoutStallTimeout;
        if (stdinClosed) {
            base = std::max(m_state->eofObservedAt.value_or(now), m_state->lastProgress);
            limit = m_eofStdoutStallTimeout;
        }
        return remainingFromLimitMs(now, base, limit);
#else
        if (!hasPending()) return -1;
        Clock::time_point base = m_lastProgress;
        std::chrono::milliseconds limit = m_stdoutStallTimeout;
        if (stdinClosed) {
            base = std::max(m_eofObservedAt.value_or(now), m_lastProgress);
            limit = m_eofStdoutStallTimeout;
        }
        return remainingFromLimitMs(now, base, limit);
#endif
    }

    void fail() {
#if defined(_WIN32)
        {
            const std::lock_guard lock(m_state->mutex);
            m_state->failed = true;
            m_state->discarded = true;
            m_state->stopping = true;
            m_state->queue.clear();
            m_state->queuedBytes = 0;
        }
        stop();
#else
        m_failed = true;
        resetOutBuffer(m_out, m_sent);
#endif
    }

    void stop() noexcept {
#if defined(_WIN32)
        if (!m_worker.joinable()) return;
        try {
            {
                const std::lock_guard lock(m_state->mutex);
                if (m_state->queuedBytes > 0 || m_state->inFlightBytes > 0) m_state->discarded = true;
                m_state->stopping = true;
                m_state->queue.clear();
                m_state->queuedBytes = 0;
            }
            m_state->cv.notify_all();
            {
                std::unique_lock lock(m_state->mutex);
                m_state->doneCv.wait(lock, [this] { return m_state->workerStarted || m_state->workerExited; });
                const HANDLE threadHandle = m_state->workerThread.get();
                const HANDLE outputHandle = m_state->outputHandle;
                while (!m_state->workerExited) {
                    if (threadHandle != nullptr) {
                        lock.unlock();
                        (void)::CancelSynchronousIo(threadHandle);
                        lock.lock();
                    } else if (outputHandle != INVALID_HANDLE_VALUE) {
                        lock.unlock();
                        (void)::CancelIoEx(outputHandle, nullptr);
                        lock.lock();
                    }
                    if (m_state->workerExited) break;
                    (void)m_state->doneCv.wait_for(lock, std::chrono::milliseconds(5), [this] { return m_state->workerExited; });
                }
            }
            m_worker.join();
        } catch (...) {  // NOLINT(bugprone-empty-catch): stop/destructor must not throw
        }
#endif
    }

    int fd() const noexcept { return m_fd; }
    bool hasPending() const {
#if defined(_WIN32)
        const std::lock_guard lock(m_state->mutex);
        return !m_state->failed && (m_state->queuedBytes > 0 || m_state->inFlightBytes > 0);
#else
        return !m_failed && m_sent < m_out.size();
#endif
    }
    bool isBackpressured() const {
#if defined(_WIN32)
        const std::lock_guard lock(m_state->mutex);
        return !m_state->failed && (m_state->queuedBytes + m_state->inFlightBytes >= kWinOutputBackpressureBytes);
#else
        return hasPending();
#endif
    }
    bool failed() const {
#if defined(_WIN32)
        const std::lock_guard lock(m_state->mutex);
        return m_state->failed || m_state->discarded;
#else
        return m_failed;
#endif
    }

private:
#if defined(_WIN32)
    // Thread-safe: `mutex` guards queue, byte counts, progress timestamps,
    // failure/discard/stop flags and `workerThread`. Shared between
    // OutputTransport and its joined worker thread so the thread lambda
    // captures no raw `this` (rule 12).
    struct WinState {
        std::mutex mutex;
        std::condition_variable cv;
        std::condition_variable doneCv;
        HANDLE outputHandle = INVALID_HANDLE_VALUE;
        transport::Handle wakeWrite = transport::kNoHandle;
        std::deque<std::string> queue;
        std::size_t queuedBytes = 0;
        std::size_t inFlightBytes = 0;
        Clock::time_point lastProgress{};
        std::optional<Clock::time_point> eofObservedAt;
        bool failed = false;
        bool discarded = false;
        bool stopping = false;
        bool workerStarted = false;
        bool workerExited = false;
        WinHandle workerThread;
    };

    static void writeLoopWin(const std::shared_ptr<WinState>& state) {
        // Windows output worker thread only.
        struct ExitGuard {
            const std::shared_ptr<WinState>& target;
            explicit ExitGuard(const std::shared_ptr<WinState>& s) : target(s) {}
            ~ExitGuard() {
                try {
                    {
                        const std::lock_guard lock(target->mutex);
                        target->workerExited = true;
                    }
                    target->doneCv.notify_all();
                } catch (...) {  // NOLINT(bugprone-empty-catch): destructor must not throw
                }
            }
            ExitGuard(const ExitGuard&) = delete;
            ExitGuard& operator=(const ExitGuard&) = delete;
        };
        const ExitGuard exitGuard(state);
        try {
            {
                WinHandle selfThread = duplicateCurrentThreadHandle();
                const std::lock_guard lock(state->mutex);
                state->workerThread = std::move(selfThread);
                state->workerStarted = true;
            }
            state->doneCv.notify_all();
            const bool isPipe = (::GetFileType(state->outputHandle) == FILE_TYPE_PIPE);
            std::size_t writeChunkBytes = isPipe ? kWinPipeWriteChunkBytes : kWinWriteChunkBytes;
            while (true) {
                std::string chunk;
                {
                    std::unique_lock lock(state->mutex);
                    state->cv.wait(lock, [&] { return state->stopping || state->failed || !state->queue.empty(); });
                    if (state->stopping || state->failed) {
                        if (!state->queue.empty()) state->discarded = true;
                        state->queue.clear();
                        state->queuedBytes = 0;
                        return;
                    }
                    chunk = std::move(state->queue.front());
                    state->queue.pop_front();
                    state->queuedBytes = state->queuedBytes >= chunk.size() ? (state->queuedBytes - chunk.size()) : 0;
                    state->inFlightBytes = chunk.size();
                }
                std::size_t offset = 0;
                while (offset < chunk.size()) {
                    const DWORD toWrite = static_cast<DWORD>(std::min<std::size_t>(chunk.size() - offset, writeChunkBytes));
                    const auto writeStart = Clock::now();
                    DWORD written = 0;
                    const BOOL ok = ::WriteFile(state->outputHandle, chunk.data() + offset, toWrite, &written, nullptr);
                    if (ok == 0 || written == 0) {
                        const DWORD err = ok == 0 ? ::GetLastError() : ERROR_BROKEN_PIPE;
                        {
                            const std::lock_guard lock(state->mutex);
                            state->inFlightBytes = 0;
                            state->discarded = true;
                            if (!(err == ERROR_OPERATION_ABORTED && state->stopping)) state->failed = true;
                            state->queue.clear();
                            state->queuedBytes = 0;
                        }
                        transport::wake(state->wakeWrite);
                        return;
                    }
                    const auto writeEnd = Clock::now();
                    if (isPipe) {
                        const auto elapsed = writeEnd - writeStart;
                        if (elapsed >= std::chrono::milliseconds(25)) {
                            writeChunkBytes = std::max(kWinMinPipeWriteChunkBytes, writeChunkBytes / 2);
                        } else if (elapsed < std::chrono::milliseconds(5) && writeChunkBytes < kWinPipeWriteChunkBytes) {
                            writeChunkBytes = std::min(kWinPipeWriteChunkBytes, writeChunkBytes * 2);
                        }
                    }
                    offset += static_cast<std::size_t>(written);
                    bool shouldWake = false;
                    bool stopNow = false;
                    {
                        const std::lock_guard lock(state->mutex);
                        const std::size_t before = state->queuedBytes + state->inFlightBytes;
                        state->inFlightBytes = chunk.size() - offset;
                        const std::size_t after = state->queuedBytes + state->inFlightBytes;
                        state->lastProgress = writeEnd;
                        if (state->stopping || state->failed) {
                            if (after > 0) state->discarded = true;
                            state->inFlightBytes = 0;
                            state->queue.clear();
                            state->queuedBytes = 0;
                            stopNow = true;
                        } else if (after == 0) {
                            state->eofObservedAt = std::nullopt;
                            shouldWake = true;
                        } else if (before >= kWinOutputBackpressureBytes && after < kWinOutputBackpressureBytes) {
                            shouldWake = true;
                        }
                    }
                    if (stopNow) return;
                    if (shouldWake) transport::wake(state->wakeWrite);
                }
            }
        } catch (...) {  // NOLINT(bugprone-empty-catch): worker thread must not terminate
            {
                const std::lock_guard lock(state->mutex);
                state->failed = true;
                state->discarded = true;
                state->inFlightBytes = 0;
                state->queue.clear();
                state->queuedBytes = 0;
            }
            transport::wake(state->wakeWrite);
        }
    }

    int m_fd;
    std::chrono::milliseconds m_stdoutStallTimeout;
    std::chrono::milliseconds m_eofStdoutStallTimeout;
    // Shared between OutputTransport and its joined worker thread (rule 12).
    std::shared_ptr<WinState> m_state;
    std::thread m_worker;
#else
    int m_fd;
    std::chrono::milliseconds m_stdoutStallTimeout;
    std::chrono::milliseconds m_eofStdoutStallTimeout;
    bool m_failed = false;
    std::string m_out;
    std::size_t m_sent = 0;
    std::optional<int> m_savedFlags;
    Clock::time_point m_lastProgress{};
    std::optional<Clock::time_point> m_eofObservedAt;
#endif
};

std::string describeRecord(const AppRecord& app) {
    const std::string name = app.info.value("project_name", std::string());
    return name.empty() ? app.instance : name;
}

// The connections to the app processes, as the tools of the client's
// session. Relay thread only. Each tools/list and tools/call goes to the
// process that chooseApp names, over a connection that stays open for later
// requests, and the process's notifications/tools/list_changed go to the
// client. Borrows the client's transport, which outlives it.
class AppLinks : public ToolProvider {
public:
    AppLinks(const RelayOptions& options, Transport& client, std::shared_ptr<Inbox> inbox)
        : m_options(options), m_local(*options.local), m_client(client), m_inbox(std::move(inbox)) {}

    // The tools the focused app lists now, the provider tools it forwards
    // among them. The local provider (the cache an app wrote, merged with
    // live sidecar provider tools) answers while no app can be asked, and
    // when the app gives no list.
    void listTools(ToolsDone done) override {
        std::string problem;
        Link* link = chosen(std::string(), problem);
        if (link == nullptr) {
            m_local.listTools(wrapDone(std::move(done)));
            return;
        }
        request(*link, "tools/list", Json::object(), Waiter{std::move(done), true});
    }
    Json resources() const override { return m_local.resources(); }
    Json readResource(const std::string& uri) const override { return m_local.readResource(uri); }

    void callTool(const std::string& name, Json arguments, CallDone done) override {
        const auto project = arguments.is_object() ? arguments.value("project", std::string()) : std::string();
        std::string problem;
        Link* link = chosen(project, problem);
        if (link == nullptr) {
            if (problem.empty()) {
                m_local.callTool(name, std::move(arguments), wrapDone(std::move(done)));
            } else {
                done(errorResult(problem));
            }
            return;
        }
        request(*link, "tools/call", Json{{"name", name}, {"arguments", std::move(arguments)}}, Waiter{std::move(done), false});
    }

    // The poll items of the open connections, after the wake/stop/output items.
    void pollItems(std::vector<transport::PollItem>& items) const {
        for (const auto& link : m_links) {
            short events = 0;
            if (link->connecting) {
                events = transport::kPollOut;
            } else {
                events = transport::kPollIn;
                if (link->sent < link->out.size()) events = transport::pollWith(events, transport::kPollOut);
            }
            items.push_back({link->fd.get(), events, 0});
        }
    }

    // Next timeout in ms for any pending non-blocking app socket connect, or -1.
    int nextTimeoutMs(Clock::time_point now) const noexcept {
        int out = -1;
        for (const auto& link : m_links) {
            if (link->connecting) clampTimeoutMs(out, msUntil(now, link->connectDeadline));
        }
        return out;
    }

    // Handles the poll results of pollItems, in the same order.
    void handle(const std::vector<transport::PollItem>& items, std::size_t first, Clock::time_point now) {
        for (std::size_t i = 0; i < m_links.size() && first + i < items.size(); ++i) {
            Link& link = *m_links[i];
            const short revents = items[first + i].revents;
            if (link.connecting) {
                const int readyMask = transport::pollWith(
                    transport::pollWith(transport::pollWith(transport::kPollOut, transport::kPollErr), transport::kPollHup),
                    transport::kPollInvalid);
                if (transport::pollHas(revents, readyMask)) {
                    if (auto ok = finishConnectEndpoint(link.fd.get()); ok) {
                        link.connecting = false;
                        flush(link);
                    } else {
                        drop(link);
                    }
                } else if (now >= link.connectDeadline) {
                    drop(link);
                }
                continue;
            }
            if (transport::pollHas(revents, transport::pollWith(transport::pollWith(transport::kPollIn, transport::kPollHup), transport::kPollErr))) read(link);
            if (link.fd.valid() && transport::pollHas(revents, transport::kPollOut)) flush(link);
            if (link.fd.valid() && transport::pollHas(revents, transport::kPollInvalid)) drop(link);
        }
        prune();
    }

private:
    // A request that waits for its app. Value.
    struct Waiter {
        CallDone done;
        // A tools/list: without the app's list, the local provider answers it.
        bool list = false;
    };

    // One app process's connection. Relay thread only.
    struct Link {
        std::string key;  // the endpoint's socket path
        transport::Fd fd;
        bool connecting = false;
        Clock::time_point connectDeadline{};
        LineReader reader;
        std::string out;
        std::size_t sent = 0;
        std::map<std::uint64_t, Waiter> waiting;
    };

    const std::vector<AppRecord>& listAppsCached(bool& fromCache) {
        if (m_options.dir.empty()) {
            m_appsCache.clear();
            fromCache = false;
            return m_appsCache;
        }
        const auto now = Clock::now();
        const DirStamp stamp = currentDirStamp(m_options.dir);
        if (m_appsCacheValid && stamp == m_appsCacheStamp && (now - m_appsCacheTime) < kAppsCacheTtl) {
            fromCache = true;
            return m_appsCache;
        }
        m_appsCache = listApps(m_options.dir, m_options.app);
        m_appsCacheStamp = stamp;
        m_appsCacheTime = now;
        m_appsCacheValid = true;
        fromCache = false;
        return m_appsCache;
    }

    // The connection to the app that `project`, else the focus, picks. Null
    // when no app runs, with `problem` empty, and when none can be asked,
    // with `problem` saying why.
    Link* chosen(const std::string& project, std::string& problem) {
        for (int attempt = 0; attempt < 2; ++attempt) {
            bool fromCache = false;
            const std::vector<AppRecord>& apps = listAppsCached(fromCache);
            if (apps.empty()) {
                problem.clear();
                return nullptr;
            }
            auto choice = chooseApp(apps, project, m_options.appTitle);
            if (const auto* refusal = std::get_if<std::string>(&choice)) {
                problem = *refusal;
                return nullptr;
            }
            Link* link = connect(std::get<AppRecord>(choice), problem);
            if (link != nullptr) return link;
            if (!fromCache) return nullptr;
            // A cached record can belong to an app that just exited: rescan once.
            m_appsCacheValid = false;
        }
        return nullptr;
    }

    void request(Link& link, const char* method, Json params, Waiter waiter) {
        const std::uint64_t id = m_nextId++;
        link.waiting.emplace(id, std::move(waiter));
        write(link, Json{{"jsonrpc", "2.0"}, {"id", id}, {"method", method}, {"params", std::move(params)}});
        prune();
    }

    // Ends one waiting request with the app's response, or with null when the app closed.
    void settle(Waiter waiter, const Json* response) {
        if (waiter.list) {
            const Json* tools = nullptr;
            if (response != nullptr) {
                if (const auto result = response->find("result"); result != response->end() && result->is_object()) {
                    if (const auto found = result->find("tools"); found != result->end() && found->is_array()) tools = &*found;
                }
            }
            if (tools != nullptr) {
                waiter.done(*tools);
            } else {
                m_local.listTools(wrapDone(std::move(waiter.done)));
            }
            return;
        }
        if (response == nullptr) {
            waiter.done(errorResult(kClosed));
            return;
        }
        if (const auto error = response->find("error"); error != response->end() && error->is_object()) {
            waiter.done(RpcError{error->value("code", rpc::kInternalError), error->value("message", std::string("The app failed."))});
            return;
        }
        const auto result = response->find("result");
        if (result == response->end()) {
            waiter.done(RpcError{rpc::kInternalError, "The app sent no result."});
        } else {
            waiter.done(*result);
        }
    }

    // The open connection to `app`, or a new one. Null with `problem` set
    // when the app does not answer.
    Link* connect(const AppRecord& app, std::string& problem) {
        const std::string key = daemon::wire::pathUtf8(app.endpoint.socket);
        for (auto& link : m_links) {
            if (link->key == key && link->fd.valid()) return link.get();
        }
        problem = "The " + m_options.appTitle + " window " + describeRecord(app) + " did not answer. Retry in a moment.";
        auto connected = startConnectEndpoint(app.endpoint);
        if (!connected) {
            // A refused connection to a live process is a sandbox or a
            // permission, not a missing app: say so, so the user can act.
            if (connected.error().code != Errc::NotFound) {
                problem = "The relay cannot connect to " + m_options.appTitle + ": " + connected.error().message +
                          ". A sandbox can block local sockets: run this MCP server outside the client's sandbox.";
            }
            return nullptr;
        }
        auto link = std::make_unique<Link>();
        link->key = key;
        link->fd = std::move(connected.value().fd);
        link->connecting = connected.value().connecting;
        if (link->connecting) link->connectDeadline = Clock::now() + kAppConnectTimeout;
        write(*link, Json{{"jsonrpc", "2.0"},
                          {"id", std::string(kInitId)},
                          {"method", "initialize"},
                          {"params",
                           {{"protocolVersion", kProtocolVersions.front()},
                            {"capabilities", Json::object()},
                            {"clientInfo", {{"name", m_options.info.name + "-relay"}, {"version", m_options.info.version}}}}}});
        write(*link, Json{{"jsonrpc", "2.0"}, {"method", "notifications/initialized"}});
        if (!link->fd.valid()) return nullptr;
        m_links.push_back(std::move(link));
        return m_links.back().get();
    }

    void write(Link& link, const Json& message) {
        if (!link.fd.valid()) return;
        std::string payload = dumpJson(message);
        payload.push_back('\n');
        const std::size_t pendingBytes = link.out.size() - link.sent;
        if (pendingBytes + payload.size() > LocalServer::kMaxQueuedBytes) {
            drop(link);
            return;
        }
        if (link.out.empty()) {
            link.out = std::move(payload);
            link.sent = 0;
        } else {
            link.out.append(payload);
        }
        if (!link.connecting) flush(link);
    }

    void flush(Link& link) {
        while (link.fd.valid() && link.sent < link.out.size()) {
            const std::string_view rest = std::string_view(link.out).substr(link.sent);
            const std::ptrdiff_t n = transport::sendSome(link.fd.get(), std::as_bytes(std::span(rest.data(), rest.size())));
            if (n == transport::kIoWouldBlock) {
                compactOutBuffer(link.out, link.sent);
                return;
            }
            if (n < 0) {
                drop(link);
                return;
            }
            link.sent += static_cast<std::size_t>(n);
            compactOutBuffer(link.out, link.sent);
        }
        resetOutBuffer(link.out, link.sent);
    }

    void read(Link& link) {
        std::array<std::byte, 65536> buffer{};
        while (link.fd.valid()) {
            const std::ptrdiff_t n = transport::recvSome(link.fd.get(), buffer);
            if (n == transport::kIoWouldBlock) return;
            if (n <= 0) {
                drop(link);
                return;
            }
            // NOLINTNEXTLINE(cppcoreguidelines-pro-type-reinterpret-cast): bytes as text
            const std::string_view bytes(reinterpret_cast<const char*>(buffer.data()), static_cast<std::size_t>(n));
            for (auto& event : link.reader.feedEvents(bytes)) {
                if (event.oversized) {
                    drop(link, RpcError{rpc::kInternalError, std::string(kOversizedReply)});
                    return;
                }
                answer(link, event.line);
                if (!link.fd.valid()) return;
            }
            if (link.reader.dropped() > 0) {
                drop(link, RpcError{rpc::kInternalError, std::string(kOversizedReply)});
                return;
            }
        }
    }

    // Closes a connection and ends each call that waits on it. prune() removes
    // it. When `protocolError` is set, every waiting request settles with that
    // explicit JSON-RPC error instead of the app-closed fallback.
    void drop(Link& link, std::optional<RpcError> protocolError = std::nullopt) {
        link.fd.reset();
        link.connecting = false;
        resetOutBuffer(link.out, link.sent);
        m_appsCacheValid = false;
        auto waiting = std::exchange(link.waiting, {});
        for (auto& [id, waiter] : waiting) {
            if (protocolError.has_value()) {
                waiter.done(*protocolError);
            } else {
                settle(std::move(waiter), nullptr);
            }
        }
    }

    void prune() {
        std::erase_if(m_links, [](const std::unique_ptr<Link>& link) { return !link->fd.valid(); });
    }

    void answer(Link& link, const std::string& line) {
        const Json message = Json::parse(line, nullptr, false);
        if (!message.is_object()) return;
        const auto id = message.find("id");
        if (id == message.end()) {
            // A notification of the app. A changed tool list goes to the
            // client, which lists the tools again.
            const auto method = message.find("method");
            if (method != message.end() && method->is_string() && method->get_ref<const std::string&>() == kListChanged) {
                m_client.send(dumpJson(Json{{"jsonrpc", "2.0"}, {"method", kListChanged}}));
            }
            return;
        }
        if (id->is_string() && id->get_ref<const std::string&>() == kInitId) {
            // An app that refuses the session serves no call.
            if (message.contains("error")) drop(link);
            return;
        }
        if (!id->is_number_unsigned()) return;
        const auto it = link.waiting.find(id->get<std::uint64_t>());
        if (it == link.waiting.end()) return;
        Waiter waiter = std::move(it->second);
        link.waiting.erase(it);
        settle(std::move(waiter), &message);
    }

    // Ensures local provider completions from background threads run on the
    // relay thread, while synchronous completions on the relay thread run inline.
    CallDone wrapDone(CallDone done) const {
        const std::shared_ptr<Inbox> inbox = m_inbox;
        // std::function requires copyable callables; shared_ptr wraps the
        // move-once callback and payload transferred onto the relay inbox.
        auto shared = std::make_shared<CallDone>(std::move(done));
        return [inbox, shared = std::move(shared)](std::variant<Json, RpcError> outcome) mutable {
            if (std::this_thread::get_id() == inbox->relayThread) {
                (*shared)(std::move(outcome));
                return;
            }
            auto payload = std::make_shared<std::variant<Json, RpcError>>(std::move(outcome));
            inbox->post([shared = std::move(shared), payload = std::move(payload)]() mutable { (*shared)(std::move(*payload)); });
        };
    }

    const RelayOptions& m_options;
    ToolProvider& m_local;
    Transport& m_client;
    // Shared with the relay loop and async local completions so late callbacks post safely.
    std::shared_ptr<Inbox> m_inbox;
    std::uint64_t m_nextId = 1;
    std::vector<std::unique_ptr<Link>> m_links;
    std::vector<AppRecord> m_appsCache;
    DirStamp m_appsCacheStamp;
    Clock::time_point m_appsCacheTime{};
    bool m_appsCacheValid = false;
};

}  // namespace

CachedTools::CachedTools(std::filesystem::path dir, std::string app, CodeSurface surface, std::string unavailable)
    : m_dir(std::move(dir)), m_app(std::move(app)), m_surface(std::move(surface)), m_unavailable(std::move(unavailable)) {}

void CachedTools::listTools(ToolsDone done) {
    const Json cache = m_dir.empty() ? Json() : readToolsCache(m_dir, m_app);
    if (cache.is_object() && cache.contains("tools") && cache["tools"].is_array()) {
        done(cache["tools"]);
        return;
    }
    done(Json::array({executeCodeTool(m_surface, CommandCatalog{}, CodeLimits{})}));
}

void CachedTools::callTool(const std::string&, Json, CallDone done) {
    done(errorResult(!m_unavailable.empty() ? m_unavailable : "No " + m_surface.appTitle + " is open. Open it, then retry."));
}

Json CachedTools::resources() const {
    const Json cache = m_dir.empty() ? Json() : readToolsCache(m_dir, m_app);
    return cache.is_object() && cache.contains("resources") && cache["resources"].is_array() ? cache["resources"] : Json::array();
}

Json CachedTools::readResource(const std::string& uri) const {
    const Json cache = m_dir.empty() ? Json() : readToolsCache(m_dir, m_app);
    if (!cache.is_object() || !cache.contains("contents") || !cache["contents"].contains(uri)) return nullptr;
    return cache["contents"][uri];
}

#if defined(NODETOOL_MCP_TEST_HOOKS)
int runRelayImpl(const RelayOptions& options, const RelayTestHooks* hooks) {
#else
int runRelayImpl(const RelayOptions& options) {
#endif
#if defined(_WIN32)
    (void)::_setmode(options.input, _O_BINARY);
    (void)::_setmode(options.output, _O_BINARY);
#endif
    transport::ignoreBrokenPipeSignal();
    auto wake = transport::makeWakePipe();
    if (!wake) return 1;
#if !defined(_WIN32)
    auto readerCancel = transport::makeWakePipe();
    if (!readerCancel) return 1;
#endif
    auto inbox = std::make_shared<Inbox>();
    inbox->relayThread = std::this_thread::get_id();
    inbox->wake = std::move(wake).value();
#if !defined(_WIN32)
    inbox->readerCancel = std::move(readerCancel).value();
#endif
#if defined(NODETOOL_MCP_TEST_HOOKS)
    if (hooks != nullptr && hooks->onInboxUpdated) {
        inbox->onInboxUpdated = hooks->onInboxUpdated;
    }
#endif
    StdinReader reader(inbox, options.input);

    OutputTransport output(options.output, inbox->wake.write.get(), options.stdoutStallTimeout, options.eofStdoutStallTimeout);
    AppLinks apps(options, output, inbox);
    ServerInfo info = options.info;
    // AppLinks passes the app's notifications/tools/list_changed on.
    info.toolsListChanged = true;
    Session session(std::move(info), apps, output);
    int status = 0;
    std::vector<transport::PollItem> items;
    std::deque<LineEvent> localLines;
    std::optional<Clock::time_point> eofProviderDeadline;
    bool providerGraceExpired = false;
    bool sessionClosed = false;

    while (true) {
        output.flush();
        if (output.failed()) {
            status = 1;
            break;
        }
        std::deque<std::function<void()>> tasks;
        bool ended = false;
#if defined(_WIN32)
        bool peerClosed = false;
#endif
        bool inboxHasMore = false;
        bool notifySpace = false;
#if defined(NODETOOL_MCP_TEST_HOOKS)
        if (hooks != nullptr && hooks->beforePopInbox && !output.isBackpressured() && localLines.empty()) {
            bool anyQueued = false;
            {
                const std::lock_guard lock(inbox->mutex);
                anyQueued = !inbox->lines.empty();
            }
            if (anyQueued) hooks->beforePopInbox();
        }
#endif
        {
            const std::lock_guard lock(inbox->mutex);
            tasks.swap(inbox->tasks);
            ended = inbox->ended;
#if defined(_WIN32)
            peerClosed = inbox->peerClosed;
#endif
            if (!output.isBackpressured() && localLines.empty() && !inbox->lines.empty()) {
                std::size_t poppedBytes = 0;
                while (!inbox->lines.empty()) {
                    LineEvent ev = std::move(inbox->lines.front());
                    inbox->lines.pop_front();
                    const std::size_t bytes = ev.line.size();
                    inbox->queuedBytes = inbox->queuedBytes >= bytes ? (inbox->queuedBytes - bytes) : 0;
                    poppedBytes += bytes;
                    localLines.push_back(std::move(ev));
                    if (localLines.size() >= kPopBatchLines || poppedBytes >= kPopBatchBytes) break;
                }
                notifySpace = poppedBytes > 0;
            }
            inboxHasMore = !inbox->lines.empty();
        }
        if (notifySpace) inbox->spaceCv.notify_one();

        for (auto& task : tasks) {
            task();
            if (output.failed()) break;
        }
        if (output.failed()) {
            status = 1;
            break;
        }

        bool reclaimAfterLargeFrame = false;
        while (!localLines.empty() && !output.isBackpressured() && !output.failed()) {
            std::size_t lineBytes = 0;
            bool wasOversized = false;
            {
                LineEvent event = std::move(localLines.front());
                localLines.pop_front();
                lineBytes = event.line.size();
                wasOversized = event.oversized;
                if (wasOversized) {
                    session.rejectOversized();
                } else {
                    session.receive(event.line);
                }
            }
            if (wasOversized || lineBytes >= kReclaimHeapThreshold) reclaimAfterLargeFrame = true;
        }
        if (reclaimAfterLargeFrame) reclaimLargeHeap();
        if (output.failed()) {
            status = 1;
            break;
        }

        const auto now = Clock::now();
        const bool allInputDispatched = ended && localLines.empty() && !inboxHasMore;
        bool waitingProvider = false;
        if (allInputDispatched) {
            if (!providerGraceExpired && session.pending() > 0) {
                if (!eofProviderDeadline.has_value()) eofProviderDeadline = now + kEofDrainGrace;
                if (now >= *eofProviderDeadline) {
                    session.close();
                    sessionClosed = true;
                    providerGraceExpired = true;
                    eofProviderDeadline.reset();
                } else {
                    waitingProvider = true;
                }
            } else {
                eofProviderDeadline.reset();
                if (!sessionClosed) {
                    session.close();
                    sessionClosed = true;
                }
            }
            if (!waitingProvider && !output.hasPending()) break;
        }

        bool stdinClosed = ended;
#if defined(_WIN32)
        stdinClosed = stdinClosed || peerClosed;
#else
        if (!stdinClosed && output.hasPending()) stdinClosed = inputPeerClosed(options.input);
#endif
        if (output.checkStall(now, stdinClosed)) {
            status = 1;
            break;
        }

        const bool hasMoreInput = !output.isBackpressured() && (inboxHasMore || !localLines.empty());
        const bool pollApps = !allInputDispatched || waitingProvider;

        items.clear();
        items.push_back({inbox->wake.read.get(), transport::kPollIn, 0});
#if !defined(_WIN32)
        std::size_t stopIdx = kNoIndex;
        std::size_t outIdx = kNoIndex;
        if (options.stopFd >= 0) {
            stopIdx = items.size();
            items.push_back({options.stopFd, transport::kPollIn, 0});
        }
        if (output.hasPending()) {
            outIdx = items.size();
            items.push_back({output.fd(), transport::kPollOut, 0});
        }
#endif
        const std::size_t appsFirst = items.size();
        if (pollApps) apps.pollItems(items);

        int timeoutMs = -1;
        if (hasMoreInput) clampTimeoutMs(timeoutMs, 0);
        if (waitingProvider && eofProviderDeadline.has_value()) clampTimeoutMs(timeoutMs, msUntil(now, *eofProviderDeadline));
        if (output.hasPending()) {
            clampTimeoutMs(timeoutMs, output.remainingStallMs(now, stdinClosed));
#if !defined(_WIN32)
            // Wake periodically on POSIX while stdout is stalled and stdin has not reached EOF yet
            // so peer close (POLLHUP / broken pipe) is noticed promptly even while readLoop
            // is paused on inbox->spaceCv. On Windows readLoop owns input polling and wakes inbox->wake.
            if (!stdinClosed) clampTimeoutMs(timeoutMs, 100);
#endif
        }
        if (pollApps) {
            if (const int appTimeout = apps.nextTimeoutMs(now); appTimeout >= 0) clampTimeoutMs(timeoutMs, appTimeout);
        }

        if (transport::pollStreams(items, timeoutMs) < 0) {
            status = 1;
            break;
        }
        if (transport::pollHas(items[0].revents, transport::kPollIn)) transport::drainWake(inbox->wake.read.get());
#if !defined(_WIN32)
        if (stopIdx != kNoIndex &&
            transport::pollHas(items[stopIdx].revents,
                               transport::pollWith(transport::pollWith(transport::kPollIn, transport::kPollHup), transport::kPollErr))) {
            drainSignalFd(options.stopFd);
            break;
        }
        if (outIdx != kNoIndex && items[outIdx].revents != 0) {
            if (transport::pollHas(items[outIdx].revents, transport::kPollInvalid)) {
                output.fail();
            } else {
                output.flush();
            }
            if (output.failed()) {
                status = 1;
                break;
            }
        }
#endif
        if (pollApps) {
            apps.handle(items, appsFirst, Clock::now());
            if (output.failed()) {
                status = 1;
                break;
            }
        }
    }

    session.close();
    output.flush();
    if (output.failed() || output.hasPending()) status = 1;
    output.stop();
    if (output.failed()) status = 1;
    reader.stop();
    return status;
}

int runRelay(const RelayOptions& options) {
#if defined(NODETOOL_MCP_TEST_HOOKS)
    return runRelayImpl(options, nullptr);
#else
    return runRelayImpl(options);
#endif
}

#if defined(NODETOOL_MCP_TEST_HOOKS)
int runRelayForTest(const RelayOptions& options, const RelayTestHooks* hooks) {
    return runRelayImpl(options, hooks);
}
#endif

}  // namespace nodetool::mcp

