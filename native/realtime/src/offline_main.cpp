#include "nodetool/realtime/offline.h"
#ifdef NT_REALTIME_LIVE_BENCH
#include "nodetool/realtime/live_bench.h"
#endif
#include <atomic>
#include <cstdint>
#include <iostream>
#include <memory>
#include <stdexcept>
#include <vector>
#if !defined(_WIN32) && !defined(__EMSCRIPTEN__) && defined(NT_REALTIME_TEST_HOOKS)
#include <algorithm>
#include <charconv>
#include <chrono>
#include <cstdlib>
#include <string_view>
#endif
#if !defined(_WIN32) && !defined(__EMSCRIPTEN__)
#include <cerrno>
#include <csignal>
#include <signal.h>
#include <thread>
#include <unistd.h>
#ifdef NT_REALTIME_TEST_HOOKS
#include <fcntl.h>
#include <poll.h>
#include <sys/stat.h>
#endif
#if defined(__APPLE__)
#include <sys/event.h>
#include <sys/time.h>
#elif defined(__linux__)
#include <poll.h>
#include <sys/eventfd.h>
#include <sys/signalfd.h>
#endif
#endif

namespace {
#if !defined(_WIN32) && !defined(__EMSCRIPTEN__)
// Single-owner move-only RAII wrapper for one POSIX file descriptor (native
// rules 6, 9). Accessed only by its current owning thread.
class ScopedFd {
public:
    ScopedFd() = default;
    explicit ScopedFd(int fd) noexcept : m_fd(fd) {}
    ~ScopedFd() { reset(); }
    ScopedFd(const ScopedFd&) = delete;
    ScopedFd& operator=(const ScopedFd&) = delete;
    ScopedFd(ScopedFd&& other) noexcept : m_fd(other.m_fd) { other.m_fd = -1; }
    ScopedFd& operator=(ScopedFd&& other) noexcept {
        if (this != &other) {
            reset();
            m_fd = other.m_fd;
            other.m_fd = -1;
        }
        return *this;
    }
    int get() const noexcept { return m_fd; }
    explicit operator bool() const noexcept { return m_fd >= 0; }
    void reset(int fd = -1) noexcept {
        if (m_fd >= 0) { (void)::close(m_fd); }
        m_fd = fd;
    }

private:
    int m_fd = -1;
};

#if defined(__APPLE__)
void drainPendingSignal(int sig) noexcept {
    sigset_t pending;
    sigemptyset(&pending);
    if (::sigpending(&pending) == 0 && sigismember(&pending, sig) == 1) {
        sigset_t single;
        sigemptyset(&single);
        sigaddset(&single, sig);
        int consumed = 0;
        (void)::sigwait(&single, &consumed);
    }
}
#endif

// Main thread only. Blocks SIGTERM and SIGINT before any worker starts.
// Restores m_oldMask on unwind if watcher initialization fails; once the CLI
// outcome is decided, keepBlockedThroughExit() keeps termination signals
// blocked through final process exit so no post-commit signal window exists
// (ASTRA-R3-CORE-20, native rules 6, 9, 14).
class ScopedSignalMask {
public:
    ScopedSignalMask() noexcept {
        sigemptyset(&m_masked);
        sigaddset(&m_masked, SIGTERM);
        sigaddset(&m_masked, SIGINT);
        m_installed = (::pthread_sigmask(SIG_BLOCK, &m_masked, &m_oldMask) == 0);
    }
    ~ScopedSignalMask() {
        if (!m_installed || m_keepBlockedThroughExit) { return; }
        (void)::pthread_sigmask(SIG_SETMASK, &m_oldMask, nullptr);
    }
    ScopedSignalMask(const ScopedSignalMask&) = delete;
    ScopedSignalMask& operator=(const ScopedSignalMask&) = delete;

    bool installed() const noexcept { return m_installed; }
    void keepBlockedThroughExit() noexcept { m_keepBlockedThroughExit = true; }
    const sigset_t& masked() const noexcept { return m_masked; }

private:
    sigset_t m_masked{};
    sigset_t m_oldMask{};
    bool m_installed = false;
    bool m_keepBlockedThroughExit = false;
};

#ifdef NT_REALTIME_TEST_HOOKS
constexpr std::chrono::milliseconds kMaxTeardownGateTimeout{10'000};

int parseOptionalEnvFd(const char* name) noexcept {
    const char* raw = std::getenv(name);
    if (raw == nullptr || *raw == '\0') { return -1; }
    const std::string_view sv(raw);
    int fd = -1;
    const auto res = std::from_chars(sv.data(), sv.data() + sv.size(), fd);
    if (res.ec != std::errc{} || res.ptr != sv.data() + sv.size() || fd < 0) { return -1; }
    return fd;
}

std::chrono::milliseconds readTeardownGateTimeout() noexcept {
    const char* raw = std::getenv("NT_REALTIME_TEST_TEARDOWN_GATE_TIMEOUT_MS");
    if (raw == nullptr || *raw == '\0') { return kMaxTeardownGateTimeout; }
    const std::string_view sv(raw);
    std::int64_t ms = 0;
    const auto res = std::from_chars(sv.data(), sv.data() + sv.size(), ms);
    if (res.ec != std::errc{} || res.ptr != sv.data() + sv.size() || ms <= 0) {
        return kMaxTeardownGateTimeout;
    }
    return std::chrono::milliseconds(std::min<std::int64_t>(ms, kMaxTeardownGateTimeout.count()));
}

bool isPipeFdWithAccess(int fd, int forbiddenMode) noexcept {
    if (fd <= STDERR_FILENO) { return false; }
    struct stat st {};
    if (::fstat(fd, &st) != 0 || !S_ISFIFO(st.st_mode)) { return false; }
    const int flags = ::fcntl(fd, F_GETFL);
    if (flags < 0) { return false; }
    return (static_cast<unsigned int>(flags) & static_cast<unsigned int>(O_ACCMODE)) !=
           static_cast<unsigned int>(forbiddenMode);
}

// Optional deterministic teardown barrier compiled ONLY into the test-enabled
// executable (`nodetool-realtime-test`) so offline_test can deliver a real
// POSIX signal right after the watcher joins and FDs close, immediately before
// ~ScopedSignalMask() executes (ASTRA-R3-CORE-20, ASTRA-R4-CORE-15). Validates
// that each FD is a distinct pipe/FIFO with matching access mode and bounds all
// waits with an internal steady_clock deadline.
void waitForTestTeardownGate() noexcept {
    const int readyRaw = parseOptionalEnvFd("NT_REALTIME_TEST_TEARDOWN_READY_FD");
    const int gateRaw = parseOptionalEnvFd("NT_REALTIME_TEST_TEARDOWN_GATE_FD");
    if (readyRaw >= 0 && readyRaw == gateRaw) { return; }

    ScopedFd ready(isPipeFdWithAccess(readyRaw, O_RDONLY) ? readyRaw : -1);
    ScopedFd gate(isPipeFdWithAccess(gateRaw, O_WRONLY) ? gateRaw : -1);

    if (ready) {
        constexpr std::chrono::milliseconds kReadyWriteTimeout{1'000};
        const auto started = std::chrono::steady_clock::now();
        for (;;) {
            const auto elapsed = std::chrono::steady_clock::now() - started;
            if (elapsed >= kReadyWriteTimeout) { break; }
            const auto remaining = std::chrono::duration_cast<std::chrono::milliseconds>(
                kReadyWriteTimeout - elapsed);
            const int pollMs = static_cast<int>(std::max<std::int64_t>(1, remaining.count()));
            struct pollfd pfd {};
            pfd.fd = ready.get();
            pfd.events = POLLOUT;
            const int pr = ::poll(&pfd, 1, pollMs);
            if (pr < 0) {
                if (errno == EINTR) { continue; }
                break;
            }
            if (pr == 0) { continue; }
            const unsigned revents = static_cast<unsigned>(pfd.revents);
            if ((revents & (static_cast<unsigned>(POLLERR) | static_cast<unsigned>(POLLHUP) |
                            static_cast<unsigned>(POLLNVAL))) != 0U) {
                break;
            }
            if ((revents & static_cast<unsigned>(POLLOUT)) != 0U) {
                const char byte = 'R';
                const ssize_t n = ::write(ready.get(), &byte, 1);
                if (n < 0 && errno == EINTR) { continue; }
                break;
            }
        }
        ready.reset();
    }

    if (gate) {
        const auto timeout = readTeardownGateTimeout();
        const auto started = std::chrono::steady_clock::now();
        for (;;) {
            const auto elapsed = std::chrono::steady_clock::now() - started;
            if (elapsed >= timeout) { break; }
            const auto remaining = std::chrono::duration_cast<std::chrono::milliseconds>(
                timeout - elapsed);
            const int pollMs = static_cast<int>(std::max<std::int64_t>(1, remaining.count()));
            struct pollfd pfd {};
            pfd.fd = gate.get();
            pfd.events = POLLIN;
            const int pr = ::poll(&pfd, 1, pollMs);
            if (pr < 0) {
                if (errno == EINTR) { continue; }
                break;
            }
            if (pr == 0) { continue; }
            const unsigned revents = static_cast<unsigned>(pfd.revents);
            if ((revents & (static_cast<unsigned>(POLLERR) | static_cast<unsigned>(POLLNVAL))) != 0U) {
                break;
            }
            if ((revents & static_cast<unsigned>(POLLIN)) != 0U) {
                char buf = 0;
                const ssize_t n = ::read(gate.get(), &buf, 1);
                if (n < 0 && errno == EINTR) { continue; }
                if (n <= 0) { break; }
            } else if ((revents & static_cast<unsigned>(POLLHUP)) != 0U) {
                break;
            }
        }
    }
}
#endif

// Thread-safe (lock-free atomics): shared via std::shared_ptr between
// ScopedOfflineSignalWatcher (main thread) and its internal signal-waiter
// thread so neither mutable global state nor a raw `this` capture is needed
// (native rules 1, 9, 12, 14).
struct OfflineSignalState {
    std::atomic<bool> cancelRequested{false};
    std::atomic<int> receivedSignal{0};
    std::atomic<bool> stopping{false};
};

// Main thread only. Owns scoped POSIX SIGTERM/SIGINT watching for one CLI
// invocation with zero mutable global state (native rules 6, 9, 12, 13, 14).
// Blocks SIGTERM/SIGINT before spawning workers so all child threads inherit
// the blocked mask, fails initialization explicitly on setup error (restoring
// the prior mask during constructor unwind), and keeps termination signals
// blocked through final process exit once keepSignalsBlockedUntilExit() is
// called after offlineMain() decides the CLI outcome.
class ScopedOfflineSignalWatcher {
public:
    ScopedOfflineSignalWatcher()
        : m_state(std::make_shared<OfflineSignalState>()) {
        if (!m_signalMask.installed()) {
            throw std::runtime_error("Failed to install POSIX termination signal mask");
        }
#if defined(__APPLE__)
        m_kq.reset(::kqueue());
        if (!m_kq) {
            throw std::runtime_error("Failed to create kqueue for termination signal watcher");
        }
        struct kevent changes[3]{};
        EV_SET(&changes[0], SIGTERM, EVFILT_SIGNAL, EV_ADD | EV_ENABLE | EV_CLEAR, 0, 0, nullptr);
        EV_SET(&changes[1], SIGINT, EVFILT_SIGNAL, EV_ADD | EV_ENABLE | EV_CLEAR, 0, 0, nullptr);
        EV_SET(&changes[2], 1, EVFILT_USER, EV_ADD | EV_ENABLE | EV_CLEAR, 0, 0, nullptr);
        if (::kevent(m_kq.get(), changes, 3, nullptr, 0, nullptr) != 0) {
            m_kq.reset();
            throw std::runtime_error("Failed to register termination signal watcher kevents");
        }
        // Catch any signal that arrived between pthread_sigmask and kevent registration.
        for (const int sig : {SIGTERM, SIGINT}) {
            sigset_t pending;
            sigemptyset(&pending);
            if (::sigpending(&pending) == 0 && sigismember(&pending, sig) == 1) {
                int expected = 0;
                (void)m_state->receivedSignal.compare_exchange_strong(expected, sig, std::memory_order_acq_rel);
                m_state->cancelRequested.store(true, std::memory_order_release);
                drainPendingSignal(sig);
            }
        }
        const int kqFd = m_kq.get();
        auto state = m_state;
        m_watcher = std::jthread([kqFd, state = std::move(state)] {
            for (;;) {
                struct kevent ev{};
                const int n = ::kevent(kqFd, nullptr, 0, &ev, 1, nullptr);
                if (n < 0) {
                    if (errno == EINTR) { continue; }
                    return;
                }
                if (n == 0) { continue; }
                if (ev.filter == EVFILT_USER) { return; }
                if (ev.filter == EVFILT_SIGNAL) {
                    const int sig = static_cast<int>(ev.ident);
                    int expected = 0;
                    (void)state->receivedSignal.compare_exchange_strong(expected, sig, std::memory_order_acq_rel);
                    state->cancelRequested.store(true, std::memory_order_release);
                    drainPendingSignal(sig);
                }
            }
        });
#elif defined(__linux__)
        m_sigFd.reset(::signalfd(-1, &m_signalMask.masked(), SFD_NONBLOCK | SFD_CLOEXEC));
        m_wakeFd.reset(::eventfd(0, EFD_NONBLOCK | EFD_CLOEXEC));
        if (!m_sigFd || !m_wakeFd) {
            m_sigFd.reset();
            m_wakeFd.reset();
            throw std::runtime_error("Failed to create signalfd/eventfd for termination signal watcher");
        }
        const int sigFd = m_sigFd.get();
        const int wakeFd = m_wakeFd.get();
        auto state = m_state;
        m_watcher = std::jthread([sigFd, wakeFd, state = std::move(state)] {
            struct pollfd fds[2]{};
            fds[0].fd = sigFd;
            fds[0].events = POLLIN;
            fds[1].fd = wakeFd;
            fds[1].events = POLLIN;
            for (;;) {
                const int n = ::poll(fds, 2, -1);
                if (n < 0) {
                    if (errno == EINTR) { continue; }
                    return;
                }
                if ((fds[1].revents & POLLIN) != 0) { return; }
                if ((fds[0].revents & POLLIN) != 0) {
                    struct signalfd_siginfo si{};
                    while (::read(sigFd, &si, sizeof(si)) == static_cast<ssize_t>(sizeof(si))) {
                        const int sig = static_cast<int>(si.ssi_signo);
                        int expected = 0;
                        (void)state->receivedSignal.compare_exchange_strong(expected, sig, std::memory_order_acq_rel);
                        state->cancelRequested.store(true, std::memory_order_release);
                    }
                }
            }
        });
#else
        const sigset_t mask = m_signalMask.masked();
        auto state = m_state;
        m_watcher = std::jthread([mask, state = std::move(state)] {
            while (!state->stopping.load(std::memory_order_acquire)) {
                struct timespec ts{0, 10'000'000};
                const int sig = ::sigtimedwait(&mask, nullptr, &ts);
                if (sig > 0) {
                    int expected = 0;
                    (void)state->receivedSignal.compare_exchange_strong(expected, sig, std::memory_order_acq_rel);
                    state->cancelRequested.store(true, std::memory_order_release);
                }
            }
        });
#endif
    }

    ~ScopedOfflineSignalWatcher() {
        m_state->stopping.store(true, std::memory_order_release);
#if defined(__APPLE__)
        if (m_kq) {
            struct kevent trigger{};
            EV_SET(&trigger, 1, EVFILT_USER, 0, NOTE_TRIGGER, 0, nullptr);
            (void)::kevent(m_kq.get(), &trigger, 1, nullptr, 0, nullptr);
        }
        if (m_watcher.joinable()) { m_watcher.join(); }
        m_kq.reset();
#elif defined(__linux__)
        if (m_wakeFd) {
            const std::uint64_t one = 1;
            (void)::write(m_wakeFd.get(), &one, sizeof(one));
        }
        if (m_watcher.joinable()) { m_watcher.join(); }
        if (m_sigFd) {
            struct signalfd_siginfo si{};
            while (::read(m_sigFd.get(), &si, sizeof(si)) == static_cast<ssize_t>(sizeof(si))) {}
        }
        m_wakeFd.reset();
        m_sigFd.reset();
#else
        if (m_watcher.joinable()) { m_watcher.join(); }
#endif
#ifdef NT_REALTIME_TEST_HOOKS
        waitForTestTeardownGate();
#endif
    }

    ScopedOfflineSignalWatcher(const ScopedOfflineSignalWatcher&) = delete;
    ScopedOfflineSignalWatcher& operator=(const ScopedOfflineSignalWatcher&) = delete;

    void keepSignalsBlockedUntilExit() noexcept { m_signalMask.keepBlockedThroughExit(); }
    const std::atomic<bool>* cancelFlag() const noexcept { return &m_state->cancelRequested; }
    int receivedSignal() const noexcept { return m_state->receivedSignal.load(std::memory_order_acquire); }

private:
    // Declared first so m_watcher joins and fds close before m_signalMask
    // runs (restoring m_oldMask on constructor unwind, or keeping SIGTERM/SIGINT
    // blocked through final process exit once keepSignalsBlockedUntilExit() ran).
    ScopedSignalMask m_signalMask;
#if defined(__APPLE__)
    ScopedFd m_kq;
#elif defined(__linux__)
    ScopedFd m_sigFd;
    ScopedFd m_wakeFd;
#endif
    // Shared with the signal-waiter thread (native rules 1, 12).
    std::shared_ptr<OfflineSignalState> m_state;
    std::jthread m_watcher;
};
#endif

template<class Character>
int entry(int argc, Character** arguments) {
    try {
        if (argc < 2 || std::filesystem::path(arguments[1]) != "live") { return nt::realtime::offlineMain({}); }
        std::vector<std::string> argv;
        argv.reserve(static_cast<std::size_t>(argc - 2));
        for (int i = 2; i < argc; ++i) {
            const auto utf8 = std::filesystem::path(arguments[i]).u8string();
            argv.emplace_back(utf8.begin(), utf8.end());
        }
#ifdef NT_REALTIME_LIVE_BENCH
        // The browser candidate build compiles this file without the live session.
        if (!argv.empty() && argv[0] == "bench") { return nt::realtime::liveBenchMain(std::span<const std::string>(argv).subspan(1)); }
#endif
#if !defined(_WIN32) && !defined(__EMSCRIPTEN__)
        ScopedOfflineSignalWatcher signalWatcher;
        bool cancelled = false;
        const int rc = nt::realtime::offlineMain(argv, signalWatcher.cancelFlag(), &cancelled);
        // Process-level signal policy: keep SIGTERM/SIGINT blocked through
        // final CLI exit once offlineMain has decided the outcome so no late
        // signal arriving during teardown can terminate the process after commit.
        signalWatcher.keepSignalsBlockedUntilExit();
        if (cancelled) {
            const int sig = signalWatcher.receivedSignal();
            if (sig > 0) { return 128 + sig; }
        }
        return rc;
#else
        return nt::realtime::offlineMain(argv);
#endif
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n';
        return 2;
    }
}
}
#ifdef _WIN32
int wmain(int argc, wchar_t** argv) { return entry(argc, argv); }
#else
int main(int argc, char** argv) { return entry(argc, argv); }
#endif
