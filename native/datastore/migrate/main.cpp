// nodetool-migrate: the database migrations of a data folder, in a process of
// their own (docs/plans/native-apps/daemon.md, section 8). The owner of the
// folder keeps `writer.lock` and starts this helper. The helper serializes
// concurrent migration invocations under `<dbDir>/migrate.lock`, verifies its
// parent holds `writer.lock` before every transaction and commit, detects
// parent exit via OS events, and rolls back cleanly on SIGTERM.
//
//   nodetool-migrate --database <path> --parent-locked <instanceId> [--bundle <migrate.bin>]
//   nodetool-migrate compile --bundle <migrate.js> --out <migrate.bin>
//
// Exit status: 0 the schema is current, 1 the migration failed, 2 usage,
// 3 refused: the holder record of writer.lock does not name the parent process
// and <instanceId> (or writer.lock was released), 4 the parent ended while the
// migration ran.
// stdout: one line {"applied": <count>}. stderr: the failure and the log.
#include "host/sqlite.h"
#include "js/engine.h"

#include <nodetool/datastore/writer_lock.h>
#include <nodetool/sqlite_connections.h>

#include <algorithm>
#include <array>
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <exception>
#include <filesystem>
#include <fstream>
#include <functional>
#include <iterator>
#include <memory>
#include <mutex>
#include <optional>
#include <random>
#include <span>
#include <stdexcept>
#include <string>
#include <string_view>
#include <system_error>
#include <thread>
#include <utility>
#include <vector>

#if defined(_WIN32)
#ifndef NOMINMAX
#define NOMINMAX
#endif
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>

#include <tlhelp32.h>
#else
#include <cerrno>
#include <csignal>
#include <fcntl.h>
#include <poll.h>
#include <pthread.h>
#include <sys/file.h>
#include <sys/stat.h>
#include <unistd.h>
#if defined(__APPLE__)
#include <mach-o/dyld.h>
#endif
#if defined(__APPLE__) || defined(__FreeBSD__) || defined(__OpenBSD__) || defined(__NetBSD__)
#define NODETOOL_MIGRATE_USE_KQUEUE 1
#include <sys/event.h>
#elif defined(__linux__)
#include <sys/syscall.h>
#endif
#endif

namespace {

namespace fs = std::filesystem;
namespace js = gr::js;
using Clock = std::chrono::steady_clock;
using Args = const std::vector<js::Value>&;

constexpr int kExitOk = 0;
constexpr int kExitFailed = 1;
constexpr int kExitUsage = 2;
constexpr int kExitRefused = 3;
constexpr int kExitParentGone = 4;

// The file format of migrate.bin: this magic, the FNV-1a hash of the payload
// in 8 little-endian bytes, then the engine's module bytecode. The bytecode
// is valid only for the QuickJS build of the helper that wrote it, and the
// engine refuses another version.
constexpr std::array<std::uint8_t, 8> kMagic{'N', 'T', 'M', 'I', 'G', 'R', '0', '1'};
constexpr std::size_t kHeaderSize = kMagic.size() + 8;
constexpr std::size_t kHeapBytes = std::size_t(512) << 20U;
constexpr std::size_t kMaxTimers = 1000;
constexpr auto kMigrateLockTimeout = std::chrono::milliseconds(30000);
constexpr auto kWriterLockRecheckInterval = std::chrono::milliseconds(1);

std::uint64_t fnv1a(std::span<const std::uint8_t> bytes) noexcept {
    std::uint64_t hash = 14695981039346656037ULL;
    for (const std::uint8_t byte : bytes) {
        hash ^= byte;
        hash *= 1099511628211ULL;
    }
    return hash;
}

std::string utf8(const fs::path& path) {
    const auto text = path.u8string();
    return {text.begin(), text.end()};
}

fs::path pathOf(std::string_view text) { return fs::path(std::u8string(text.begin(), text.end())); }

#ifndef _WIN32

// Move-only RAII owner for one POSIX file descriptor. Calling thread only.
class ScopedFd {
public:
    explicit ScopedFd(int fd = -1) noexcept : m_fd(fd) {}
    ~ScopedFd() { reset(); }
    ScopedFd(const ScopedFd&) = delete;
    ScopedFd& operator=(const ScopedFd&) = delete;
    ScopedFd(ScopedFd&& other) noexcept : m_fd(std::exchange(other.m_fd, -1)) {}
    ScopedFd& operator=(ScopedFd&& other) noexcept {
        if (this != &other) {
            reset();
            m_fd = std::exchange(other.m_fd, -1);
        }
        return *this;
    }

    int get() const noexcept { return m_fd; }
    bool valid() const noexcept { return m_fd >= 0; }
    int release() noexcept { return std::exchange(m_fd, -1); }
    void reset(int fd = -1) noexcept {
        if (m_fd >= 0) (void)::close(m_fd);
        m_fd = fd;
    }

private:
    int m_fd = -1;
};

// Immutable pipe endpoint pair initialized before threads start.
// Thread affinity: created once on the main thread; readEnd is read by the
// ParentWatch thread and writeEnd is written by the signal handler or main thread.
struct SignalPipe {
    int readEnd = -1;
    int writeEnd = -1;
};

SignalPipe openNonBlockingPipe() noexcept {
    std::array<int, 2> fds{-1, -1};
    if (::pipe(fds.data()) != 0) return {};
    auto closeBoth = [&] {
        if (fds[0] >= 0) (void)::close(fds[0]);
        if (fds[1] >= 0) (void)::close(fds[1]);
    };
    for (const int fd : fds) {
        if (::fcntl(fd, F_SETFD, FD_CLOEXEC) != 0) {
            closeBoth();
            return {};
        }
        const int flags = ::fcntl(fd, F_GETFL, 0);
        if (flags < 0 ||
            ::fcntl(fd, F_SETFL, static_cast<int>(static_cast<unsigned>(flags) | static_cast<unsigned>(O_NONBLOCK))) !=
                0) {
            closeBoth();
            return {};
        }
    }
    return {fds[0], fds[1]};
}

// Self-pipe written by the async-signal-safe SIGTERM/SIGINT handler.
// Initialized once before handlers are installed and immutable thereafter.
const SignalPipe& signalPipe() {
    static const SignalPipe pipe = openNonBlockingPipe();
    return pipe;
}

// Non-copyable, non-movable RAII owner for an internal non-blocking wake pipe.
// Thread affinity: writeEnd is written by the main thread during teardown while
// readEnd is polled by the ParentWatch thread; destroyed only after join.
class UniquePipe {
public:
    UniquePipe() noexcept : m_pipe(openNonBlockingPipe()) {}
    ~UniquePipe() {
        if (m_pipe.readEnd >= 0) (void)::close(m_pipe.readEnd);
        if (m_pipe.writeEnd >= 0) (void)::close(m_pipe.writeEnd);
    }
    UniquePipe(const UniquePipe&) = delete;
    UniquePipe& operator=(const UniquePipe&) = delete;
    UniquePipe(UniquePipe&&) = delete;
    UniquePipe& operator=(UniquePipe&&) = delete;

    int readFd() const noexcept { return m_pipe.readEnd; }
    bool valid() const noexcept { return m_pipe.readEnd >= 0 && m_pipe.writeEnd >= 0; }
    [[nodiscard]] bool notify() const noexcept {
        if (m_pipe.writeEnd < 0) return false;
        const char byte = 1;
        for (;;) {
            const ssize_t n = ::write(m_pipe.writeEnd, &byte, 1);
            if (n == 1) return true;
            if (n < 0 && errno == EINTR) continue;
            if (n < 0 && (errno == EAGAIN || errno == EWOULDBLOCK)) return true;
            return false;
        }
    }

private:
    SignalPipe m_pipe;
};

#else

// Move-only RAII owner for one Win32 HANDLE. Calling thread only.
class ScopedHandle {
public:
    explicit ScopedHandle(HANDLE handle = INVALID_HANDLE_VALUE) noexcept : m_handle(handle) {}
    ~ScopedHandle() { reset(); }
    ScopedHandle(const ScopedHandle&) = delete;
    ScopedHandle& operator=(const ScopedHandle&) = delete;
    ScopedHandle(ScopedHandle&& other) noexcept : m_handle(std::exchange(other.m_handle, INVALID_HANDLE_VALUE)) {}
    ScopedHandle& operator=(ScopedHandle&& other) noexcept {
        if (this != &other) {
            reset();
            m_handle = std::exchange(other.m_handle, INVALID_HANDLE_VALUE);
        }
        return *this;
    }

    HANDLE get() const noexcept { return m_handle; }
    bool valid() const noexcept { return m_handle != INVALID_HANDLE_VALUE && m_handle != nullptr; }
    HANDLE release() noexcept { return std::exchange(m_handle, INVALID_HANDLE_VALUE); }
    void reset(HANDLE handle = INVALID_HANDLE_VALUE) noexcept {
        if (m_handle != INVALID_HANDLE_VALUE && m_handle != nullptr) (void)::CloseHandle(m_handle);
        m_handle = handle;
    }

private:
    HANDLE m_handle = INVALID_HANDLE_VALUE;
};

#endif

std::optional<std::vector<std::uint8_t>> readFile(const fs::path& path) {
#ifndef _WIN32
    ScopedFd fd(::open(path.c_str(), O_RDONLY | O_CLOEXEC | O_NONBLOCK));
    if (!fd.valid()) return std::nullopt;
    struct stat st{};
    if (::fstat(fd.get(), &st) != 0 || !S_ISREG(st.st_mode)) return std::nullopt;
    std::vector<std::uint8_t> out;
    if (st.st_size > 0) out.reserve(static_cast<std::size_t>(st.st_size));
    std::array<std::uint8_t, 65536> buf{};
    for (;;) {
        const ssize_t n = ::read(fd.get(), buf.data(), buf.size());
        if (n > 0) {
            out.insert(out.end(), buf.begin(), buf.begin() + n);
            continue;
        }
        if (n == 0) return out;
        if (errno == EINTR) continue;
        return std::nullopt;
    }
#else
    std::ifstream in(path, std::ios::binary);
    if (!in) return std::nullopt;
    std::vector<std::uint8_t> out{std::istreambuf_iterator<char>(in), std::istreambuf_iterator<char>()};
    if (in.bad()) return std::nullopt;
    return out;
#endif
}

// --- The process: its own file, its parent, signals -------------------------

fs::path selfExecutable() {
#if defined(_WIN32)
    std::wstring buffer(32768, L'\0');
    const DWORD size = GetModuleFileNameW(nullptr, buffer.data(), static_cast<DWORD>(buffer.size()));
    if (size == 0 || size >= buffer.size()) return {};
    buffer.resize(size);
    return fs::path(buffer);
#elif defined(__APPLE__)
    std::uint32_t size = 0;
    (void)_NSGetExecutablePath(nullptr, &size);
    std::string buffer(size, '\0');
    if (_NSGetExecutablePath(buffer.data(), &size) != 0) return {};
    std::error_code ec;
    const fs::path resolved = fs::canonical(fs::path(buffer.c_str()), ec);
    return ec ? fs::path(buffer.c_str()) : resolved;
#else
    std::error_code ec;
    const fs::path resolved = fs::read_symlink("/proc/self/exe", ec);
    return ec ? fs::path() : resolved;
#endif
}

// The id of this process.
std::int64_t currentPid() noexcept {
#if defined(_WIN32)
    return static_cast<std::int64_t>(::GetCurrentProcessId());
#else
    return static_cast<std::int64_t>(::getpid());
#endif
}

// The id of the process that started this one. 0: not known.
std::int64_t parentPid() noexcept {
#if defined(_WIN32)
    const DWORD self = GetCurrentProcessId();
    const HANDLE snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
    if (snapshot == INVALID_HANDLE_VALUE) return 0;
    std::int64_t parent = 0;
    PROCESSENTRY32W entry{};
    entry.dwSize = sizeof(entry);
    if (Process32FirstW(snapshot, &entry) != 0) {
        do {
            if (entry.th32ProcessID == self) {
                parent = static_cast<std::int64_t>(entry.th32ParentProcessID);
                break;
            }
        } while (Process32NextW(snapshot, &entry) != 0);
    }
    (void)CloseHandle(snapshot);
    return parent;
#else
    return static_cast<std::int64_t>(::getppid());
#endif
}

} // namespace

#ifndef _WIN32
extern "C" {
// Async-signal-safe SIGTERM/SIGINT handler: writes one byte carrying the signal
// number to the pre-opened non-blocking self-pipe, retrying EINTR and
// preserving errno.
static void handleMigrateTerminationSignal(int sig) {
    const int saved = errno;
    const std::uint8_t byte = static_cast<std::uint8_t>(sig > 0 && sig < 128 ? sig : SIGTERM);
    const int fd = signalPipe().writeEnd;
    if (fd >= 0) {
        ssize_t rc = 0;
        do {
            rc = ::write(fd, &byte, 1);
        } while (rc < 0 && errno == EINTR);
    }
    errno = saved;
}
}
#endif

namespace {

bool installPosixTerminationSignals(std::string& errorOut) {
#ifndef _WIN32
    (void)std::signal(SIGPIPE, SIG_IGN);
    const SignalPipe& pipe = signalPipe();
    if (pipe.readEnd < 0 || pipe.writeEnd < 0) {
        errorOut = "cannot create POSIX signal self-pipe for cancellation monitoring";
        return false;
    }
    struct sigaction action{};
    action.sa_handler = handleMigrateTerminationSignal;
    sigemptyset(&action.sa_mask);
    action.sa_flags = SA_RESETHAND | SA_RESTART;
    if (::sigaction(SIGTERM, &action, nullptr) != 0) {
        errorOut = "sigaction(SIGTERM) failed: " + std::string(std::strerror(errno));
        return false;
    }
    if (::sigaction(SIGINT, &action, nullptr) != 0) {
        errorOut = "sigaction(SIGINT) failed: " + std::string(std::strerror(errno));
        return false;
    }
#else
    (void)errorOut;
#endif
    return true;
}

void reRaiseSignalIfAny(int sig) {
#ifndef _WIN32
    if (sig == 0) return;
    std::fflush(stdout);
    std::fflush(stderr);
    (void)std::signal(sig, SIG_DFL);
    (void)::raise(sig);
#else
    (void)sig;
#endif
}

// Shared cancellation, watcher-error, and SQLite-interrupt state owned by
// migrate() (main thread), ParentWatch (watch thread), and RunState (engine
// thread). gr::host::installSqlite() receives only `connections`
// (`std::shared_ptr<gr::SqliteConnections>`), not `StopState` itself.
// Thread-safe: atomics guard stopRequested/terminatedSignal/watcherFailed,
// errorMutex guards watcherError, wakeMutex guards wakeCv notifications, and
// connections is internally mutex-synchronized.
struct StopState {
    std::atomic<bool> stopRequested{false};
    std::atomic<int> terminatedSignal{0};
    std::atomic<bool> watcherFailed{false};
    std::mutex errorMutex;
    std::array<char, 256> watcherError{};  // guarded by errorMutex
    // Shared with gr::host::installSqlite so ParentWatch can call interruptAll().
    std::shared_ptr<gr::SqliteConnections> connections = std::make_shared<gr::SqliteConnections>();
    std::mutex wakeMutex;
    std::condition_variable wakeCv;

    void triggerSignal(int sig) noexcept {
        int expected = 0;
        (void)terminatedSignal.compare_exchange_strong(expected, sig, std::memory_order_acq_rel);
        stopRequested.store(true, std::memory_order_release);
        if (connections) connections->interruptAll();
        {
            std::lock_guard lock(wakeMutex);
        }
        wakeCv.notify_all();
    }

    void triggerWatcherFailure(std::string_view reason) noexcept {
        {
            std::lock_guard lock(errorMutex);
            if (watcherError[0] == '\0' && !reason.empty()) {
                const std::size_t n = std::min(reason.size(), watcherError.size() - 1);
                std::memcpy(watcherError.data(), reason.data(), n);
                watcherError[n] = '\0';
            }
        }
        watcherFailed.store(true, std::memory_order_release);
        stopRequested.store(true, std::memory_order_release);
        if (connections) connections->interruptAll();
        {
            std::lock_guard lock(wakeMutex);
        }
        wakeCv.notify_all();
    }

    std::string watcherErrorText() {
        std::lock_guard lock(errorMutex);
        return std::string(watcherError.data());
    }
};

// Thread-safe (lock-free atomic): shared via std::shared_ptr between
// ParentWatch (main thread) and its watch thread so teardown always has a
// bounded stop predicate even when OS wake-handle creation or signaling fails
// (Rules 1, 9, 12).
struct WatchStopFlag {
    std::atomic<bool> stopped{false};
};

// Watches the parent process via OS exit notifications (kqueue EVFILT_PROC on
// macOS/BSD, pidfd_open+poll on Linux, WaitForMultipleObjects on Windows) and
// monitors the POSIX termination self-pipe so SIGTERM interrupts SQLite for a
// clean transaction rollback and lock-row release.
//
// Thread affinity: constructed and destroyed on the main thread; m_initError is
// written only during construction before the watch thread starts and read on
// the main thread. Startup failures populate m_initError instead of silently
// running unmonitored; runtime watcher failures set StopState::watcherFailed
// and retain bounded fallback polling until teardown joins.
class ParentWatch {
public:
    ParentWatch(std::int64_t parent, std::shared_ptr<StopState> stopState)
        : m_stopState(std::move(stopState)), m_watchStop(std::make_shared<WatchStopFlag>()) {
        auto exitParentGoneNow = [&]() noexcept {
            if (m_stopState && m_stopState->connections) m_stopState->connections->interruptAll();
            std::_Exit(kExitParentGone);
        };
#if defined(_WIN32)
        m_stopEvent.reset(::CreateEventW(nullptr, TRUE, FALSE, nullptr));
        ScopedHandle process(::OpenProcess(SYNCHRONIZE, FALSE, static_cast<DWORD>(parent)));
        if (!process.valid()) {
            const DWORD err = ::GetLastError();
            if (err == ERROR_INVALID_PARAMETER) exitParentGoneNow();
            m_initError = "cannot open parent process handle for monitoring (err=" + std::to_string(err) + ")";
            return;
        }
        HANDLE stopHandle = m_stopEvent.valid() ? m_stopEvent.get() : nullptr;
        auto shared = m_stopState;
        auto watchStop = m_watchStop;
        try {
            m_thread = std::thread([process = std::move(process), stopHandle, shared = std::move(shared),
                                    watchStop = std::move(watchStop)]() {
                auto exitParentGone = [&]() noexcept {
                    if (shared && shared->connections) shared->connections->interruptAll();
                    std::_Exit(kExitParentGone);
                };
                auto waitFailedFallback = [&](DWORD waited, DWORD err) {
                    if (::WaitForSingleObject(process.get(), 0) == WAIT_OBJECT_0) exitParentGone();
                    if (shared) {
                        std::array<char, 192> msg{};
                        (void)std::snprintf(msg.data(), msg.size(),
                                            "Windows parent wait failed (result=%lu, err=%lu)",
                                            static_cast<unsigned long>(waited), static_cast<unsigned long>(err));
                        shared->triggerWatcherFailure(msg.data());
                    }
                    // Retain bounded fallback polling while the engine unwinds so parent
                    // death is still detected and ~ParentWatch() always joins promptly.
                    while (!watchStop->stopped.load(std::memory_order_acquire)) {
                        const DWORD fallbackWait = ::WaitForSingleObject(process.get(), 25);
                        if (fallbackWait == WAIT_OBJECT_0) exitParentGone();
                        if (fallbackWait == WAIT_TIMEOUT) continue;
                        std::this_thread::sleep_for(std::chrono::milliseconds(25));
                    }
                };
                try {
                    if (stopHandle != nullptr) {
                        std::array<HANDLE, 2> handles{process.get(), stopHandle};
                        while (!watchStop->stopped.load(std::memory_order_acquire)) {
                            const DWORD waited = ::WaitForMultipleObjects(static_cast<DWORD>(handles.size()),
                                                                          handles.data(), FALSE, 250);
                            if (waited == WAIT_OBJECT_0) exitParentGone();
                            if (waited == WAIT_OBJECT_0 + 1) return;
                            if (waited == WAIT_TIMEOUT) continue;
                            waitFailedFallback(waited, ::GetLastError());
                            return;
                        }
                        return;
                    }
                    while (!watchStop->stopped.load(std::memory_order_acquire)) {
                        const DWORD waited = ::WaitForSingleObject(process.get(), 25);
                        if (waited == WAIT_OBJECT_0) exitParentGone();
                        if (waited == WAIT_TIMEOUT) continue;
                        waitFailedFallback(waited, ::GetLastError());
                        return;
                    }
                } catch (const std::exception& ex) {
                    if (shared) shared->triggerWatcherFailure(ex.what());
                } catch (...) {
                    if (shared) shared->triggerWatcherFailure("parent watcher threw unexpected exception");
                }
            });
        } catch (const std::exception& ex) {
            m_initError = std::string("cannot start parent watch thread: ") + ex.what();
        }
#else
        const int sigFd = signalPipe().readEnd;
        if (sigFd < 0) {
            m_initError = "POSIX signal self-pipe is unavailable";
            return;
        }
        if (!m_wakePipe.valid()) {
            m_initError = "cannot create watcher wake pipe";
            return;
        }
        const int wakeFd = m_wakePipe.readFd();
        auto shared = m_stopState;
        auto watchStop = m_watchStop;

#if defined(NODETOOL_MIGRATE_USE_KQUEUE)
        ScopedFd kq(::kqueue());
        bool sigRegistered = false;
        if (kq.valid() && ::fcntl(kq.get(), F_SETFD, FD_CLOEXEC) != 0) kq.reset();
        if (kq.valid()) {
            struct kevent procEv{};
            EV_SET(&procEv, static_cast<std::uintptr_t>(parent), EVFILT_PROC, EV_ADD | EV_ONESHOT, NOTE_EXIT, 0,
                   nullptr);
            if (::kevent(kq.get(), &procEv, 1, nullptr, 0, nullptr) < 0) {
                if (errno == ESRCH) exitParentGoneNow();
                kq.reset();
            } else {
                // Close the registration race: if the parent died before EVFILT_PROC
                // attached (or its PID was already reused), getppid() already changed.
                if (static_cast<std::int64_t>(::getppid()) != parent) exitParentGoneNow();
                std::array<struct kevent, 2> watchEvs{};
                int watchCount = 0;
                EV_SET(&watchEvs[watchCount++], static_cast<std::uintptr_t>(wakeFd), EVFILT_READ, EV_ADD, 0, 0,
                       nullptr);
                EV_SET(&watchEvs[watchCount++], static_cast<std::uintptr_t>(sigFd), EVFILT_READ, EV_ADD, 0, 0, nullptr);
                sigRegistered = true;
                if (::kevent(kq.get(), watchEvs.data(), watchCount, nullptr, 0, nullptr) < 0) {
                    kq.reset();
                    sigRegistered = false;
                }
            }
        }
#elif defined(__linux__) && defined(SYS_pidfd_open)
        ScopedFd pidfd(static_cast<int>(::syscall(SYS_pidfd_open, static_cast<pid_t>(parent), 0U)));
        if (!pidfd.valid()) {
            if (errno == ESRCH) exitParentGoneNow();
        } else if (static_cast<std::int64_t>(::getppid()) != parent) {
            exitParentGoneNow();
        }
#endif

        try {
            m_thread = std::thread([parent, wakeFd, sigFd, shared = std::move(shared), watchStop = std::move(watchStop)
#if defined(NODETOOL_MIGRATE_USE_KQUEUE)
                                    ,
                                    kq = std::move(kq), sigRegistered
#elif defined(__linux__) && defined(SYS_pidfd_open)
                                    ,
                                    pidfd = std::move(pidfd)
#endif
            ]() mutable {
                auto exitParentGone = [&]() noexcept {
                    if (shared && shared->connections) shared->connections->interruptAll();
                    std::_Exit(kExitParentGone);
                };
                auto drainSignal = [&]() noexcept -> std::optional<int> {
                    std::array<std::uint8_t, 32> bytes{};
                    int sig = SIGTERM;
                    bool got = false;
                    for (;;) {
                        const ssize_t n = ::read(sigFd, bytes.data(), bytes.size());
                        if (n > 0) {
                            if (!got) {
                                sig = bytes[0] > 0 ? static_cast<int>(bytes[0]) : SIGTERM;
                                got = true;
                            }
                            continue;
                        }
                        if (n < 0 && errno == EINTR) continue;
                        break;
                    }
                    return got ? std::optional<int>(sig) : std::nullopt;
                };
                // On permanent watcher failure, publish an explicit stop/error state
                // and keep bounded getppid()+nonblocking signal polling alive while
                // the engine unwinds so parent death is still caught and join stays bounded.
                auto enterFailedWatchFallback = [&](std::string_view reason, bool pollSigFd) {
                    if (static_cast<std::int64_t>(::getppid()) != parent) exitParentGone();
                    if (shared) shared->triggerWatcherFailure(reason);
                    while (!watchStop->stopped.load(std::memory_order_acquire)) {
                        if (static_cast<std::int64_t>(::getppid()) != parent) exitParentGone();
                        if (pollSigFd) {
                            if (const auto sig = drainSignal(); sig.has_value()) {
                                if (shared) shared->triggerSignal(*sig);
                                pollSigFd = false;
                            }
                        }
                        std::this_thread::sleep_for(std::chrono::milliseconds(25));
                    }
                };
                auto pollFallback = [&](bool watchSig) {
                    while (!watchStop->stopped.load(std::memory_order_acquire)) {
                        if (static_cast<std::int64_t>(::getppid()) != parent) exitParentGone();
                        std::array<struct pollfd, 2> fds{};
                        nfds_t nfds = 0;
                        const int wakeIdx = static_cast<int>(nfds);
                        fds[nfds++] = {wakeFd, POLLIN, 0};
                        int sigIdx = -1;
                        if (watchSig) {
                            sigIdx = static_cast<int>(nfds);
                            fds[nfds++] = {sigFd, POLLIN, 0};
                        }
                        const int pr = ::poll(fds.data(), nfds, 25);
                        if (pr < 0) {
                            if (errno == EINTR) continue;
                            const int err = errno;
                            std::array<char, 192> msg{};
                            (void)std::snprintf(msg.data(), msg.size(), "parent/signal watcher poll() failed: %s",
                                                std::strerror(err));
                            enterFailedWatchFallback(msg.data(), watchSig);
                            return;
                        }
                        if (pr == 0) continue;
                        const auto wakeRevents = static_cast<unsigned>(fds[wakeIdx].revents);
                        if ((wakeRevents & static_cast<unsigned>(POLLIN)) != 0U) {
                            return;
                        }
                        if ((wakeRevents & static_cast<unsigned>(POLLHUP | POLLERR | POLLNVAL)) != 0U) {
                            if (watchStop->stopped.load(std::memory_order_acquire)) return;
                            enterFailedWatchFallback("parent/signal watcher wake pipe failed unexpectedly", watchSig);
                            return;
                        }
                        if (sigIdx >= 0) {
                            const auto sigRevents = static_cast<unsigned>(fds[sigIdx].revents);
                            if ((sigRevents & static_cast<unsigned>(POLLIN)) != 0U) {
                                const int sig = drainSignal().value_or(SIGTERM);
                                if (shared) shared->triggerSignal(sig);
                                watchSig = false;
                            } else if ((sigRevents & static_cast<unsigned>(POLLERR | POLLHUP | POLLNVAL)) != 0U) {
                                enterFailedWatchFallback("signal self-pipe failed unexpectedly", false);
                                return;
                            }
                        }
                    }
                };

                try {
#if defined(NODETOOL_MIGRATE_USE_KQUEUE)
                    if (!kq.valid()) {
                        pollFallback(true);
                        return;
                    }
                    std::array<struct kevent, 4> ready{};
                    while (!watchStop->stopped.load(std::memory_order_acquire)) {
                        struct timespec timeout{0, 250'000'000};
                        const int n =
                            ::kevent(kq.get(), nullptr, 0, ready.data(), static_cast<int>(ready.size()), &timeout);
                        if (n < 0) {
                            if (errno == EINTR) continue;
                            pollFallback(sigRegistered);
                            return;
                        }
                        if (n == 0) {
                            if (static_cast<std::int64_t>(::getppid()) != parent) exitParentGone();
                            continue;
                        }
                        for (int i = 0; i < n; ++i) {
                            const auto& ev = ready[i];
                            if (ev.filter == EVFILT_PROC) exitParentGone();
                            if (ev.filter == EVFILT_READ && static_cast<int>(ev.ident) == wakeFd) {
                                if (watchStop->stopped.load(std::memory_order_acquire) ||
                                    (static_cast<unsigned>(ev.flags) & static_cast<unsigned>(EV_EOF | EV_ERROR)) ==
                                        0U) {
                                    return;
                                }
                                enterFailedWatchFallback("parent/signal watcher wake pipe failed unexpectedly",
                                                         sigRegistered);
                                return;
                            }
                            if (ev.filter == EVFILT_READ && sigRegistered && static_cast<int>(ev.ident) == sigFd) {
                                if ((static_cast<unsigned>(ev.flags) & static_cast<unsigned>(EV_EOF | EV_ERROR)) !=
                                        0U &&
                                    ev.data == 0) {
                                    enterFailedWatchFallback("signal self-pipe failed unexpectedly", false);
                                    return;
                                }
                                const int sig = drainSignal().value_or(SIGTERM);
                                if (shared) shared->triggerSignal(sig);
                                struct kevent delEv{};
                                EV_SET(&delEv, static_cast<std::uintptr_t>(sigFd), EVFILT_READ, EV_DELETE, 0, 0,
                                       nullptr);
                                (void)::kevent(kq.get(), &delEv, 1, nullptr, 0, nullptr);
                                sigRegistered = false;
                            }
                        }
                    }
#elif defined(__linux__) && defined(SYS_pidfd_open)
                    if (!pidfd.valid()) {
                        pollFallback(true);
                        return;
                    }
                    bool watchSig = true;
                    while (!watchStop->stopped.load(std::memory_order_acquire)) {
                        std::array<struct pollfd, 3> fds{};
                        nfds_t nfds = 0;
                        const int pidIdx = static_cast<int>(nfds);
                        fds[nfds++] = {pidfd.get(), POLLIN, 0};
                        const int wakeIdx = static_cast<int>(nfds);
                        fds[nfds++] = {wakeFd, POLLIN, 0};
                        int sigIdx = -1;
                        if (watchSig) {
                            sigIdx = static_cast<int>(nfds);
                            fds[nfds++] = {sigFd, POLLIN, 0};
                        }
                        const int pr = ::poll(fds.data(), nfds, 250);
                        if (pr < 0) {
                            if (errno == EINTR) continue;
                            pollFallback(watchSig);
                            return;
                        }
                        if (pr == 0) {
                            if (static_cast<std::int64_t>(::getppid()) != parent) exitParentGone();
                            continue;
                        }
                        if ((static_cast<unsigned>(fds[pidIdx].revents) &
                             static_cast<unsigned>(POLLIN | POLLERR | POLLHUP)) != 0U) {
                            exitParentGone();
                        }
                        const auto wakeRevents = static_cast<unsigned>(fds[wakeIdx].revents);
                        if ((wakeRevents & static_cast<unsigned>(POLLIN)) != 0U) {
                            return;
                        }
                        if ((wakeRevents & static_cast<unsigned>(POLLHUP | POLLERR | POLLNVAL)) != 0U) {
                            if (watchStop->stopped.load(std::memory_order_acquire)) return;
                            enterFailedWatchFallback("parent/signal watcher wake pipe failed unexpectedly", watchSig);
                            return;
                        }
                        if (sigIdx >= 0) {
                            const auto sigRevents = static_cast<unsigned>(fds[sigIdx].revents);
                            if ((sigRevents & static_cast<unsigned>(POLLIN)) != 0U) {
                                const int sig = drainSignal().value_or(SIGTERM);
                                if (shared) shared->triggerSignal(sig);
                                watchSig = false;
                            } else if ((sigRevents & static_cast<unsigned>(POLLERR | POLLHUP | POLLNVAL)) != 0U) {
                                enterFailedWatchFallback("signal self-pipe failed unexpectedly", false);
                                return;
                            }
                        }
                    }
#else
                    pollFallback(true);
#endif
                } catch (const std::exception& ex) {
                    if (shared) shared->triggerWatcherFailure(ex.what());
                } catch (...) {
                    if (shared) shared->triggerWatcherFailure("parent watcher threw unexpected exception");
                }
            });
        } catch (const std::exception& ex) {
            m_initError = std::string("cannot start parent watch thread: ") + ex.what();
        }
#endif
    }

    ~ParentWatch() {
        m_watchStop->stopped.store(true, std::memory_order_release);
#if defined(_WIN32)
        if (m_stopEvent.valid()) {
            (void)::SetEvent(m_stopEvent.get());
        }
#else
        if (m_wakePipe.valid()) {
            // Bounded waits in the watch loop guarantee prompt exit even if
            // notify() fails unexpectedly.
            (void)m_wakePipe.notify();
        }
#endif
        if (m_thread.joinable()) m_thread.join();
    }

    ParentWatch(const ParentWatch&) = delete;
    ParentWatch& operator=(const ParentWatch&) = delete;
    ParentWatch(ParentWatch&&) = delete;
    ParentWatch& operator=(ParentWatch&&) = delete;

    [[nodiscard]] bool ok() const noexcept { return m_initError.empty(); }
    [[nodiscard]] const std::string& initError() const noexcept { return m_initError; }

private:
    std::shared_ptr<StopState> m_stopState;
    std::shared_ptr<WatchStopFlag> m_watchStop;
    std::string m_initError;
#if defined(_WIN32)
    ScopedHandle m_stopEvent;
#else
    UniquePipe m_wakePipe;
#endif
    std::thread m_thread;
};

// Runs `body` on a new thread with the stack the engine's limit assumes
// (js::kWorkerStackBytes), and waits. Windows sets that stack at link time.
void runOnEngineStack(const std::function<void()>& body) {
#if defined(_WIN32)
    body();
#else
    pthread_attr_t attr;
    if (pthread_attr_init(&attr) != 0) {
        body();
        return;
    }
    (void)pthread_attr_setstacksize(&attr, js::kWorkerStackBytes);
    pthread_t thread{};
    const auto entry = [](void* arg) -> void* {
        (*static_cast<const std::function<void()>*>(arg))();
        return nullptr;
    };
    // `body` outlives the thread: this function joins it before it returns.
    // NOLINTNEXTLINE(cppcoreguidelines-pro-type-const-cast): the pthread entry takes void*
    const bool started = pthread_create(&thread, &attr, entry, const_cast<std::function<void()>*>(&body)) == 0;
    (void)pthread_attr_destroy(&attr);
    if (started) (void)pthread_join(thread, nullptr);
    else body();
#endif
}

std::string hostName() {
#if defined(_WIN32)
    std::array<char, 256> buffer{};
    DWORD size = static_cast<DWORD>(buffer.size());
    if (GetComputerNameA(buffer.data(), &size) != 0) return std::string(buffer.data(), size);
    return "localhost";
#else
    std::array<char, 256> buffer{};
    if (::gethostname(buffer.data(), buffer.size() - 1) == 0) return buffer.data();
    return "localhost";
#endif
}

// --- The bundle --------------------------------------------------------------

// migrate.bin: beside the helper, then in Contents/Resources/modules of a
// macOS bundle, then in `modules` beside the helper.
fs::path findBundle() {
    const fs::path self = selfExecutable();
    if (self.empty()) return {};
    std::error_code ec;
    const fs::path dir = self.parent_path();
    for (const fs::path& candidate : {dir / "migrate.bin",
#if defined(__APPLE__)
                                      dir.parent_path() / "Resources" / "modules" / "migrate.bin",
#endif
                                      dir / "modules" / "migrate.bin"}) {
        if (fs::is_regular_file(candidate, ec)) return candidate;
    }
    return {};
}

std::span<const std::uint8_t> bundlePayload(const std::vector<std::uint8_t>& file) {
    if (file.size() <= kHeaderSize || !std::equal(kMagic.begin(), kMagic.end(), file.begin())) {
        throw std::runtime_error("the bundle is not a migrate.bin of this helper");
    }
    std::uint64_t stored = 0;
    for (std::size_t i = 0; i < 8; ++i) stored |= std::uint64_t(file[kMagic.size() + i]) << (8 * i);
    const std::span<const std::uint8_t> payload(file.data() + kHeaderSize, file.size() - kHeaderSize);
    if (stored != fnv1a(payload)) throw std::runtime_error("the bundle is damaged: its hash differs");
    return payload;
}

int compile(const fs::path& source, const fs::path& out) {
    const auto text = readFile(source);
    if (!text) {
        std::fprintf(stderr, "nodetool-migrate: cannot read %s\n", utf8(source).c_str());
        return kExitFailed;
    }
    std::vector<std::uint8_t> bytecode;
    std::string error;
    runOnEngineStack([&] {
        try {
            const auto engine = js::createQuickJsEngine();
            // NOLINTNEXTLINE(cppcoreguidelines-pro-type-reinterpret-cast): the file's bytes are the source text
            bytecode = engine->compileModule(std::string_view(reinterpret_cast<const char*>(text->data()), text->size()),
                                             utf8(source.filename()));
        } catch (const std::exception& e) {
            error = e.what();
        }
    });
    if (!error.empty() || bytecode.empty()) {
        std::fprintf(stderr, "nodetool-migrate: cannot compile %s: %s\n", utf8(source).c_str(), error.c_str());
        return kExitFailed;
    }
    std::vector<std::uint8_t> file(kMagic.begin(), kMagic.end());
    const std::uint64_t hash = fnv1a(bytecode);
    for (std::size_t i = 0; i < 8; ++i) file.push_back(static_cast<std::uint8_t>(hash >> (8 * i)));
    file.insert(file.end(), bytecode.begin(), bytecode.end());
    std::ofstream stream(out, std::ios::binary | std::ios::trunc);
    // NOLINTNEXTLINE(cppcoreguidelines-pro-type-reinterpret-cast): binary write
    stream.write(reinterpret_cast<const char*>(file.data()), static_cast<std::streamsize>(file.size()));
    stream.close();
    if (!stream) {
        std::fprintf(stderr, "nodetool-migrate: cannot write %s\n", utf8(out).c_str());
        return kExitFailed;
    }
    return kExitOk;
}

// --- writer.lock verification & database path confinement -------------------

// Verifies that `<dbDir>/writer.lock` is a regular file currently locked
// exclusively by `parent` with `instanceId` and compatible `database` name.
// Retries torn/empty metadata reads for up to WriterLock::kHolderReadWindow
// while the lock remains actively held. Empty string means valid.
std::string refusal(const fs::path& database, const std::string& instanceId, std::int64_t parent,
                    const StopState* stopState = nullptr) {
    if (instanceId.empty()) return "--parent-locked names no instance";
    if (parent <= 0) return "the parent process is not known";
    const fs::path dir = database.parent_path();
    const std::string expectedDb = utf8(database.filename());
    const auto deadline = Clock::now() + nodetool::datastore::WriterLock::kHolderReadWindow;

    for (;;) {
        const auto active = nodetool::datastore::WriterLock::readActiveHolder(dir);
        if (!active) return "writer.lock has no holder record: " + active.error().message;
        const auto& maybeHolder = active.value();
        if (!maybeHolder.has_value()) return "writer.lock is not held";
        const auto& holder = *maybeHolder;
        if (holder.pid == 0) {
            if (Clock::now() >= deadline) {
                return "writer.lock names process 0, and the parent is " + std::to_string(parent);
            }
            if (stopState != nullptr && stopState->stopRequested.load(std::memory_order_acquire)) {
                return "writer.lock metadata unavailable during shutdown";
            }
            std::this_thread::sleep_for(nodetool::datastore::WriterLock::kHolderReadStep);
            continue;
        }
        if (holder.pid != parent) {
            return "writer.lock names process " + std::to_string(holder.pid) + ", and the parent is " +
                   std::to_string(parent);
        }
        if (holder.instanceId != instanceId) return "writer.lock names another instance than --parent-locked";
        if (!holder.database.empty() && holder.database != expectedDb) {
            return "writer.lock names the database " + holder.database;
        }
        return {};
    }
}

// Value type owned by the calling thread (main thread only).
struct ValidatedPath {
    fs::path database;
    std::string error;
};

// Rejects symlinks on the database file (and any component under the canonical
// data folder or SQLite companion files) before canonicalizing so same-folder
// symlinks cannot bypass SQLITE_OPEN_NOFOLLOW.
ValidatedPath validateDatabasePath(const fs::path& database) {
    const fs::path filename = database.filename();
    const std::string leaf = utf8(filename);
    if (leaf.empty() || leaf == "." || leaf == "..") {
        return {{}, "database path has an invalid filename"};
    }
    const fs::path rawParent = database.parent_path();
    if (rawParent.empty()) {
        return {{}, "database path has no parent directory"};
    }

    std::error_code ec;
    const fs::file_status rawLeafStatus = fs::symlink_status(database, ec);
    if (!ec && fs::is_symlink(rawLeafStatus)) {
        return {{}, "refusing to open database symlink: " + utf8(database)};
    }
    if (ec && ec != std::errc::no_such_file_or_directory) {
        return {{}, "cannot inspect database path: " + ec.message()};
    }

    ec.clear();
    const fs::path canonicalDir = fs::canonical(rawParent, ec);
    if (ec || !fs::is_directory(canonicalDir, ec)) {
        return {{}, "database parent directory does not exist: " + utf8(rawParent)};
    }

    // Check every relative component under canonicalDir when the caller passed
    // a path rooted beneath canonicalDir (guards nested relative symlinks).
    const fs::path relFromCanonical = database.lexically_relative(canonicalDir);
    if (!relFromCanonical.empty() && *relFromCanonical.begin() != "..") {
        fs::path walked = canonicalDir;
        for (const auto& part : relFromCanonical) {
            if (part.empty() || part == ".") continue;
            if (part == "..") return {{}, "database path contains parent traversal under data directory"};
            walked /= part;
            ec.clear();
            const fs::file_status compStatus = fs::symlink_status(walked, ec);
            if (!ec && fs::is_symlink(compStatus)) {
                return {{}, "refusing to traverse symlink component: " + utf8(walked)};
            }
        }
    }

    const fs::path canonicalTarget = canonicalDir / filename;
    ec.clear();
    const fs::file_status targetStatus = fs::symlink_status(canonicalTarget, ec);
    if (!ec) {
        if (fs::is_symlink(targetStatus)) {
            return {{}, "refusing to open database symlink: " + utf8(canonicalTarget)};
        }
        if (targetStatus.type() != fs::file_type::not_found && !fs::is_regular_file(targetStatus)) {
            return {{}, "database path is not a regular file: " + utf8(canonicalTarget)};
        }
    } else if (ec != std::errc::no_such_file_or_directory) {
        return {{}, "cannot inspect database file: " + ec.message()};
    }

    for (const char* suffix : {"-wal", "-shm", "-journal"}) {
        const fs::path companion = canonicalDir / pathOf(leaf + suffix);
        ec.clear();
        const fs::file_status compStatus = fs::symlink_status(companion, ec);
        if (!ec && fs::is_symlink(compStatus)) {
            return {{}, "refusing to open symlinked SQLite companion file: " + utf8(companion)};
        }
    }

    return {canonicalTarget, {}};
}

// --- Exclusive advisory lock `<dbDir>/migrate.lock` -------------------------

// Move-only RAII exclusive advisory OS file lock on `<dbDir>/migrate.lock`
// serializing sibling `nodetool-migrate` children from the same parent.
// Thread affinity: acquired and destroyed on the QuickJS engine thread.
class MigrateLock {
public:
    MigrateLock() noexcept = default;
    ~MigrateLock() { release(); }
    MigrateLock(const MigrateLock&) = delete;
    MigrateLock& operator=(const MigrateLock&) = delete;
    MigrateLock(MigrateLock&& other) noexcept = default;
    MigrateLock& operator=(MigrateLock&& other) noexcept = default;

    bool isLocked() const noexcept {
#ifdef _WIN32
        return m_handle.valid();
#else
        return m_fd.valid();
#endif
    }

    void release() noexcept {
#ifdef _WIN32
        if (!m_handle.valid()) return;
        OVERLAPPED overlapped{};
        (void)::UnlockFileEx(m_handle.get(), 0, 1, 0, &overlapped);
        m_handle.reset();
#else
        if (!m_fd.valid()) return;
        int rc = 0;
        do {
            rc = ::flock(m_fd.get(), LOCK_UN);
        } while (rc != 0 && errno == EINTR);
        m_fd.reset();
#endif
    }

    // Acquires `<dbDir>/migrate.lock`, waiting interruptibly up to
    // kMigrateLockTimeout while checking cancellation and writer.lock health.
    std::string acquire(const fs::path& database, const std::string& instanceId, std::int64_t parent,
                        StopState& stopState, bool& writerLockLost) {
        if (isLocked()) return {};
        const fs::path lockPath = database.parent_path() / "migrate.lock";
#ifdef _WIN32
        ScopedHandle handle(::CreateFileW(lockPath.c_str(), GENERIC_READ | GENERIC_WRITE,
                                          FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, nullptr, OPEN_ALWAYS,
                                          FILE_ATTRIBUTE_NORMAL | FILE_FLAG_OPEN_REPARSE_POINT, nullptr));
        if (!handle.valid()) {
            return "cannot open migrate.lock: " +
                   std::error_code(static_cast<int>(::GetLastError()), std::system_category()).message();
        }
        BY_HANDLE_FILE_INFORMATION info{};
        if (!::GetFileInformationByHandle(handle.get(), &info) ||
            (info.dwFileAttributes & (FILE_ATTRIBUTE_REPARSE_POINT | FILE_ATTRIBUTE_DIRECTORY)) != 0 ||
            ::GetFileType(handle.get()) != FILE_TYPE_DISK) {
            return "migrate.lock is not a regular file";
        }
#else
        ScopedFd fd(::open(lockPath.c_str(), O_RDWR | O_CREAT | O_CLOEXEC | O_NOFOLLOW | O_NONBLOCK, 0600));
        if (!fd.valid()) {
            const int err = errno;
            if (err == ELOOP) return "refusing to open migrate.lock symlink";
            return "cannot open migrate.lock: " + std::error_code(err, std::generic_category()).message();
        }
        struct stat st{};
        if (::fstat(fd.get(), &st) != 0) {
            return "cannot inspect migrate.lock: " + std::error_code(errno, std::generic_category()).message();
        }
        if (!S_ISREG(st.st_mode)) return "migrate.lock is not a regular file";
#endif

        const auto deadline = Clock::now() + kMigrateLockTimeout;
        auto step = std::chrono::milliseconds(2);
        for (;;) {
            if (const std::string reason = refusal(database, instanceId, parent, &stopState); !reason.empty()) {
                writerLockLost = true;
                return "writer.lock lost while waiting for migrate.lock: " + reason;
            }
            if (stopState.stopRequested.load(std::memory_order_acquire)) {
                return "migration cancelled by signal";
            }
#ifdef _WIN32
            OVERLAPPED overlapped{};
            if (::LockFileEx(handle.get(), LOCKFILE_EXCLUSIVE_LOCK | LOCKFILE_FAIL_IMMEDIATELY, 0, 1, 0, &overlapped)) {
                m_handle = std::move(handle);
                return {};
            }
            const DWORD err = ::GetLastError();
            if (err != ERROR_LOCK_VIOLATION) {
                return "cannot lock migrate.lock: " +
                       std::error_code(static_cast<int>(err), std::system_category()).message();
            }
#else
            int rc = 0;
            do {
                rc = ::flock(fd.get(), LOCK_EX | LOCK_NB);
            } while (rc != 0 && errno == EINTR);
            if (rc == 0) {
                m_fd = std::move(fd);
                return {};
            }
            const int err = errno;
            if (err != EWOULDBLOCK && err != EAGAIN) {
                return "cannot lock migrate.lock: " + std::error_code(err, std::generic_category()).message();
            }
#endif
            const auto now = Clock::now();
            if (now >= deadline) {
                return "could not acquire migrate.lock within 30000 ms";
            }
            const auto waitUntil = std::min(deadline, now + step);
            {
                std::unique_lock lock(stopState.wakeMutex);
                (void)stopState.wakeCv.wait_until(
                    lock, waitUntil, [&] { return stopState.stopRequested.load(std::memory_order_acquire); });
            }
            if (step < std::chrono::milliseconds(10)) step += std::chrono::milliseconds(2);
        }
    }

private:
#ifdef _WIN32
    ScopedHandle m_handle;
#else
    ScopedFd m_fd;
#endif
};

// --- The run ---------------------------------------------------------------

// What the host functions and the completion of the bundle share with run().
// Engine thread only. It holds engine values, so run() clears it before the
// engine goes.
struct RunState {
    struct Timer {
        Clock::time_point due;
        js::Value callback;
    };
    fs::path database;
    std::string instanceId;
    std::int64_t parent = 0;
    // Shared with migrate() (main thread) and ParentWatch (watch thread) for
    // signal/watcher interruption; gr::host::installSqlite() receives only its
    // `connections` (`std::shared_ptr<gr::SqliteConnections>`).
    std::shared_ptr<StopState> stopState;
    std::vector<Timer> timers;
    bool done = false;
    bool writerLockLost = false;
    std::string error;
    Clock::time_point lastWriterCheck{};
    MigrateLock migrateLock;

    void verifyWriterLockOrThrow() {
        if (writerLockLost) throw std::runtime_error("writer.lock lost");
        const std::string reason = refusal(database, instanceId, parent, stopState.get());
        if (!reason.empty()) {
            writerLockLost = true;
            if (stopState && stopState->connections) stopState->connections->interruptAll();
            throw std::runtime_error("writer.lock lost: " + reason);
        }
        lastWriterCheck = Clock::now();
    }
};

// Value type produced on the engine thread and returned to main after join.
struct Outcome {
    bool ok = false;
    bool writerLockLost = false;
    std::size_t applied = 0;
    std::string error;
};

// Loads the bundle and runs it to its end. `parent` holds writer.lock. Engine thread: the thread of
// runOnEngineStack owns the engine and everything here.
Outcome run(const std::vector<std::uint8_t>& bundle, const fs::path& database, std::int64_t parent,
            const std::string& instanceId, const std::shared_ptr<StopState>& stopState) {
    Outcome outcome;
    // Shared: the host functions and the completion callbacks, which the
    // engine keeps until it is destroyed, hold it beside this function.
    const auto state = std::make_shared<RunState>();
    state->database = database;
    state->instanceId = instanceId;
    state->parent = parent;
    state->stopState = stopState;
    std::unique_ptr<js::Engine> engine = js::createQuickJsEngine();

    try {
        js::Engine& e = *engine;
        e.setMemoryLimit(kHeapBytes);
        gr::HostOptions options;
        options.sqliteDirectory = utf8(database.parent_path());
        // The parent serves this database and started this process to migrate it (refusal() checked both).
        options.sqliteOwnerPid = parent;
        options.sqliteConnections = stopState ? stopState->connections : nullptr;

        js::Value host = e.object();
        js::Value sqlite = e.object();
        gr::host::installSqlite(e, sqlite, options);
        e.set(host, "sqlite", sqlite);

        js::Value migrate = e.object();
        e.set(migrate, "database", e.string(utf8(database)));
        e.set(migrate, "log", e.function("log", 2, [](js::Engine& en, Args a) {
            const std::string level = !a.empty() ? en.toString(a[0]) : "info";
            const std::string message = a.size() > 1 ? en.toString(a[1]) : "";
            std::fprintf(stderr, "[migrate %s] %s\n", level.c_str(), message.c_str());
            return en.undefined();
        }));
        e.set(migrate, "hostname", e.function("hostname", 0, [](js::Engine& en, Args) { return en.string(hostName()); }));
        e.set(migrate, "pid", e.function("pid", 0, [](js::Engine& en, Args) {
            return en.number(static_cast<double>(currentPid()));
        }));
        // randomHex(count): `count` random bytes as lowercase hex, for row ids and the lock row's owner.
        e.set(migrate, "randomHex", e.function("randomHex", 1, [](js::Engine& en, Args a) {
            const double count = a.empty() ? 0 : en.toNumber(a[0]);
            if (!(count >= 1 && count <= 64)) throw std::runtime_error("randomHex: the count must be between 1 and 64");
            static constexpr std::string_view kDigits = "0123456789abcdef";
            std::random_device device;
            std::string out;
            for (int i = 0; i < static_cast<int>(count); ++i) {
                const unsigned byte = device() & 0xFFU;
                out.push_back(kDigits[byte >> 4U]);
                out.push_back(kDigits[byte & 0xFU]);
            }
            return en.string(out);
        }));
        // setTimer(callback, ms): the callback runs once, after every pending job.
        e.set(migrate, "setTimer", e.function("setTimer", 2, [state](js::Engine& en, Args a) {
            if (a.empty() || !en.isFunction(a[0])) throw std::runtime_error("setTimer: the callback must be a function");
            const double ms = a.size() > 1 ? en.toNumber(a[1]) : 0;
            if (!(ms >= 0 && ms <= 3600000)) throw std::runtime_error("setTimer: the delay must be between 0 and 3600000 ms");
            if (state->timers.size() >= kMaxTimers) throw std::runtime_error("setTimer: too many pending timers");
            state->timers.push_back({Clock::now() + std::chrono::milliseconds(static_cast<std::int64_t>(ms)), a[0]});
            return en.undefined();
        }));
        e.set(migrate, "acquireMigrateLock", e.function("acquireMigrateLock", 0, [state](js::Engine& en, Args) {
            const std::string err = state->migrateLock.acquire(state->database, state->instanceId, state->parent,
                                                               *state->stopState, state->writerLockLost);
            if (!err.empty()) throw std::runtime_error(err);
            state->lastWriterCheck = Clock::now();
            return en.undefined();
        }));
        e.set(migrate, "assertWriterLock", e.function("assertWriterLock", 0, [state](js::Engine& en, Args) {
            state->verifyWriterLockOrThrow();
            return en.undefined();
        }));
        e.set(migrate, "assertNotCancelled", e.function("assertNotCancelled", 1, [state](js::Engine& en, Args a) {
            const bool strict = !a.empty() && en.toBoolean(a[0]);
            if (strict || state->lastWriterCheck == Clock::time_point{} ||
                (Clock::now() - state->lastWriterCheck) >= kWriterLockRecheckInterval) {
                state->verifyWriterLockOrThrow();
            }
            if (state->stopState && state->stopState->watcherFailed.load(std::memory_order_acquire)) {
                const std::string detail = state->stopState->watcherErrorText();
                throw std::runtime_error(detail.empty() ? "parent/signal watcher failed" : detail);
            }
            if (state->stopState && state->stopState->stopRequested.load(std::memory_order_acquire)) {
                throw std::runtime_error("migration cancelled by signal");
            }
            return en.undefined();
        }));
        e.set(migrate, "isWriterLockLost", e.function("isWriterLockLost", 0, [state](js::Engine& en, Args) {
            return en.boolean(state->writerLockLost);
        }));
        e.set(host, "migrate", migrate);
        e.set(e.global(), "__host", host);

        const js::Value evaluation = e.evaluateBytecode(bundlePayload(bundle));
        if (e.isPromise(evaluation)) {
            js::then(
                e, evaluation, [state](js::Engine&, const js::Value&) { state->done = true; },
                [state](js::Engine& en, const js::Value& reason) {
                    state->done = true;
                    state->error = en.toString(reason);
                    if (state->error.empty()) state->error = "the migration failed with no message";
                });
        } else {
            state->done = true;
        }
        while (true) {
            (void)e.drainJobs();
            if (state->done) break;
            if (state->timers.empty()) throw std::runtime_error("the migration stopped with no result");
            const auto next = std::min_element(state->timers.begin(), state->timers.end(),
                                               [](const RunState::Timer& a, const RunState::Timer& b) { return a.due < b.due; });
            if (stopState) {
                std::unique_lock lock(stopState->wakeMutex);
                (void)stopState->wakeCv.wait_until(
                    lock, next->due, [&] { return stopState->stopRequested.load(std::memory_order_acquire); });
            } else {
                std::this_thread::sleep_until(next->due);
            }
            const js::Value callback = next->callback;
            state->timers.erase(next);
            (void)e.call(callback, e.undefined(), {});
        }
        if (!state->error.empty()) {
            outcome.error = state->error;
        } else {
            const double applied = e.toNumber(e.get(e.global(), "__migrated"));
            if (applied >= 0) {
                outcome.ok = true;
                outcome.applied = static_cast<std::size_t>(applied);
            } else {
                outcome.error = "the bundle ended with no count of applied migrations";
            }
        }
    } catch (const std::exception& e) {
        outcome.ok = false;
        outcome.error = e.what();
    }
    outcome.writerLockLost = state->writerLockLost;
    // Every engine value goes before the engine, and migrate.lock releases
    // strictly after SQLite handles close during engine teardown.
    state->timers.clear();
    engine->releaseRunResources();
    engine->releaseContextResources();
    engine.reset();
    state->migrateLock.release();
    return outcome;
}

int usage() {
    std::fprintf(stderr, "usage: nodetool-migrate --database <path> --parent-locked <instanceId> [--bundle <migrate.bin>]\n"
                         "       nodetool-migrate compile --bundle <migrate.js> --out <migrate.bin>\n");
    return kExitUsage;
}

int migrate(const std::vector<std::string>& args) {
    fs::path database;
    fs::path bundlePath;
    std::string instanceId;
    for (std::size_t i = 0; i < args.size(); ++i) {
        if (i + 1 >= args.size()) return usage();
        const std::string& flag = args[i];
        const std::string& value = args[++i];
        if (flag == "--database") database = pathOf(value);
        else if (flag == "--parent-locked") instanceId = value;
        else if (flag == "--bundle") bundlePath = pathOf(value);
        else return usage();
    }
    if (database.empty() || !database.is_absolute() || instanceId.empty()) return usage();

    const std::int64_t parent = parentPid();
    if (const std::string reason = refusal(database, instanceId, parent); !reason.empty()) {
        std::fprintf(stderr, "nodetool-migrate: refused: %s\n", reason.c_str());
        return kExitRefused;
    }

    const ValidatedPath validated = validateDatabasePath(database);
    if (!validated.error.empty()) {
        std::fprintf(stderr, "nodetool-migrate: %s\n", validated.error.c_str());
        return kExitFailed;
    }

    if (bundlePath.empty()) bundlePath = findBundle();
    const auto bundle = bundlePath.empty() ? std::nullopt : readFile(bundlePath);
    if (!bundle) {
        std::fprintf(stderr, "nodetool-migrate: migrate.bin was not found beside the helper\n");
        return kExitFailed;
    }

    std::string signalErr;
    if (!installPosixTerminationSignals(signalErr)) {
        std::fprintf(stderr, "nodetool-migrate: %s\n", signalErr.c_str());
        return kExitFailed;
    }
    const auto stopState = std::make_shared<StopState>();
    Outcome outcome;
    std::string watchErr;
    {
        const ParentWatch watch(parent, stopState);
        if (!watch.ok()) {
            watchErr = watch.initError();
        } else {
            runOnEngineStack([&] { outcome = run(*bundle, validated.database, parent, instanceId, stopState); });
        }
    }

    if (!watchErr.empty()) {
        std::fprintf(stderr, "nodetool-migrate: %s\n", watchErr.c_str());
        return kExitFailed;
    }
    if (outcome.writerLockLost) {
        std::fprintf(stderr, "nodetool-migrate: refused: %s\n", outcome.error.c_str());
        return kExitRefused;
    }
    if (!outcome.ok) {
        if (const int sig = stopState->terminatedSignal.load(std::memory_order_acquire); sig != 0) {
            reRaiseSignalIfAny(sig);
            return 128 + sig;
        }
        if (stopState->watcherFailed.load(std::memory_order_acquire)) {
            const std::string detail = stopState->watcherErrorText();
            std::fprintf(stderr, "nodetool-migrate: %s\n",
                         detail.empty() ? outcome.error.c_str() : detail.c_str());
            return kExitFailed;
        }
        std::fprintf(stderr, "nodetool-migrate: %s\n", outcome.error.c_str());
        return kExitFailed;
    }
    if (stopState->watcherFailed.load(std::memory_order_acquire)) {
        const std::string detail = stopState->watcherErrorText();
        std::fprintf(stderr, "nodetool-migrate: %s\n",
                     detail.empty() ? "parent/signal watcher failed" : detail.c_str());
        return kExitFailed;
    }
    std::printf("{\"applied\": %zu}\n", outcome.applied);
    return kExitOk;
}

int runMain(const std::vector<std::string>& args) {
    if (args.empty()) return usage();
    if (args.front() == "compile") {
        if (args.size() != 5 || args[1] != "--bundle" || args[3] != "--out") return usage();
        return compile(pathOf(args[2]), pathOf(args[4]));
    }
    return migrate(args);
}

} // namespace

#if defined(_WIN32)
// The wide command line: `argv` of main is in the ANSI code page.
int wmain(int argc, wchar_t** argv) try {
    std::vector<std::string> args;
    for (int i = 1; i < argc; ++i) {
        const auto text = fs::path(argv[i]).u8string();
        args.emplace_back(text.begin(), text.end());
    }
    return runMain(args);
} catch (const std::exception& e) {
    std::fprintf(stderr, "nodetool-migrate: %s\n", e.what());
    return kExitFailed;
}
#else
int main(int argc, char** argv) try {
    return runMain(std::vector<std::string>(argv + std::min(argc, 1), argv + argc));
} catch (const std::exception& e) {
    std::fprintf(stderr, "nodetool-migrate: %s\n", e.what());
    return kExitFailed;
} catch (...) {
    std::fprintf(stderr, "nodetool-migrate: unknown exception\n");
    return kExitFailed;
}
#endif
