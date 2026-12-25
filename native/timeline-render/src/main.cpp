// Thread affinity: main thread owns QCoreApplication/QGuiApplication, QRhi,
// QPainter, and FFmpeg contexts. On POSIX platforms, ScopedSignalWatcher runs
// one background signal-watcher std::jthread that monitors blocked
// SIGTERM/SIGINT and updates shared lock-free atomics in RenderCancelState;
// Windows runs single-threaded on the main thread.

#include <QtCore/QBuffer>
#include <QtCore/QByteArray>
#include <QtCore/QCoreApplication>
#include <QtCore/QCryptographicHash>
#include <QtCore/QDir>
#include <QtCore/QFile>
#include <QtCore/QFileInfo>
#include <QtCore/QJsonArray>
#include <QtCore/QJsonDocument>
#include <QtCore/QJsonObject>
#include <QtCore/QRandomGenerator>
#include <QtCore/QString>
#include <QtCore/QStringList>
#include <QtCore/QTemporaryDir>
#include <QtCore/QVersionNumber>
#include <QtCore/qfloat16.h>
#include <QtGui/QColor>
#include <QtGui/QFont>
#include <QtGui/QFontDatabase>
#include <QtGui/QGuiApplication>
#include <QtGui/QImage>
#include <QtGui/QImageReader>
#include <QtGui/QImageWriter>
#include <QtGui/QMatrix4x4>
#include <QtGui/QPainter>
#include <rhi/qrhi.h>
#include <rhi/qrhi_platform.h>
#include <rhi/qshader.h>

#if defined(Q_OS_LINUX) && QT_CONFIG(vulkan)
#include <QtGui/QVulkanInstance>
#endif

#include <algorithm>
#include <array>
#include <atomic>
#include <cerrno>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <exception>
#include <memory>
#include <optional>
#include <string>
#include <thread>
#include <utility>
#include <vector>

#ifndef _WIN32
#include <csignal>
#include <fcntl.h>
#include <signal.h>
#include <unistd.h>
#if defined(__APPLE__) || defined(__FreeBSD__) || defined(__OpenBSD__) || defined(__NetBSD__)
#define NODETOOL_TIMELINE_RENDER_USE_KQUEUE 1
#include <sys/event.h>
#include <sys/time.h>
#elif defined(__linux__)
#include <poll.h>
#include <sys/eventfd.h>
#include <sys/signalfd.h>
#endif
#else
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>
#endif

extern "C" {
#include <libavcodec/avcodec.h>
#include <libavformat/avformat.h>
#include <libavutil/audio_fifo.h>
#include <libavutil/channel_layout.h>
#include <libavutil/dict.h>
#include <libavutil/error.h>
#include <libavutil/imgutils.h>
#include <libavutil/log.h>
#include <libavutil/mathematics.h>
#include <libavutil/opt.h>
#include <libavutil/pixfmt.h>
#include <libavutil/samplefmt.h>
#include <libswresample/swresample.h>
}

namespace {

constexpr int kExitOk = 0;
constexpr int kExitRuntimeError = 1;
constexpr int kExitUsageOrPolicyError = 2;
constexpr int kExitCancelled = 3;

// ---------------------------------------------------------------------------
// Invocation-scoped POSIX cancellation watcher (ASTRA-R3-OTH-12, Rules 1, 9, 12, 13, 14)
// ---------------------------------------------------------------------------

// Thread-safe (lock-free atomics): owned by value in ScopedSignalWatcher on
// Windows (single-threaded), and shared via std::shared_ptr between
// ScopedSignalWatcher (main thread) and its POSIX signal-watcher std::jthread
// so neither mutable global state nor a raw `this` capture is needed
// (Rules 1, 9, 12, 14).
struct RenderCancelState {
    std::atomic<bool> cancelRequested{false};
    std::atomic<int> receivedSignal{0};
    std::atomic<bool> stopping{false};
    std::atomic<bool> watcherFailed{false};
    std::atomic<int> watcherError{0};
};
static_assert(std::atomic<bool>::is_always_lock_free);
static_assert(std::atomic<int>::is_always_lock_free);

bool isCancelRequested(const std::atomic<bool>* cancelFlag) noexcept
{
    return cancelFlag != nullptr && cancelFlag->load(std::memory_order_acquire);
}

#ifndef _WIN32
// Thread affinity: single owner (main thread or watcher thread). Non-copyable,
// non-movable RAII wrapper for one POSIX file descriptor (Rule 6).
class ScopedFd final {
public:
    explicit ScopedFd(int fd = -1) noexcept : m_fd(fd) {}
    ~ScopedFd() noexcept
    {
        reset();
    }

    ScopedFd(const ScopedFd&) = delete;
    ScopedFd& operator=(const ScopedFd&) = delete;
    ScopedFd(ScopedFd&&) = delete;
    ScopedFd& operator=(ScopedFd&&) = delete;

    [[nodiscard]] int get() const noexcept { return m_fd; }
    [[nodiscard]] bool valid() const noexcept { return m_fd >= 0; }

    void reset(int fd = -1) noexcept
    {
        if (m_fd >= 0) {
            (void)::close(m_fd);
        }
        m_fd = fd;
    }

    int closeChecked() noexcept
    {
        if (m_fd < 0) {
            return 0;
        }
        const int fd = m_fd;
        m_fd = -1;
        return ::close(fd);
    }

private:
    int m_fd = -1;
};

void drainPendingBlockedSignal(int sig) noexcept
{
#if defined(NODETOOL_TIMELINE_RENDER_USE_KQUEUE)
    sigset_t pending;
    sigemptyset(&pending);
    if (::sigpending(&pending) == 0 && sigismember(&pending, sig) == 1) {
        sigset_t single;
        sigemptyset(&single);
        sigaddset(&single, sig);
        int consumed = 0;
        (void)::sigwait(&single, &consumed);
    }
#else
    sigset_t single;
    sigemptyset(&single);
    sigaddset(&single, sig);
    struct timespec zero {0, 0};
    while (::sigtimedwait(&single, nullptr, &zero) > 0) {
    }
#endif
}

// Thread affinity: main thread only. Blocks SIGTERM and SIGINT before any
// worker/Qt/FFmpeg threads start so all threads inherit the blocked mask,
// preserving cooperative cleanup across repeated termination signals, and
// drains pending signals before restoring the prior mask on scope exit.
class ScopedSignalMask final {
public:
    ScopedSignalMask() noexcept
    {
        sigemptyset(&m_masked);
        sigaddset(&m_masked, SIGTERM);
        sigaddset(&m_masked, SIGINT);
        const int rc = ::pthread_sigmask(SIG_BLOCK, &m_masked, &m_oldMask);
        m_installed = (rc == 0);
        m_error = rc;
    }

    ~ScopedSignalMask() noexcept
    {
        if (!m_installed) {
            return;
        }
        // Drain any blocked SIGTERM/SIGINT delivered during teardown before
        // unmasking so restoring m_oldMask cannot abort exit after cleanup.
        if (sigismember(&m_oldMask, SIGTERM) == 0) {
            drainPendingBlockedSignal(SIGTERM);
        }
        if (sigismember(&m_oldMask, SIGINT) == 0) {
            drainPendingBlockedSignal(SIGINT);
        }
        (void)::pthread_sigmask(SIG_SETMASK, &m_oldMask, nullptr);
    }

    ScopedSignalMask(const ScopedSignalMask&) = delete;
    ScopedSignalMask& operator=(const ScopedSignalMask&) = delete;
    ScopedSignalMask(ScopedSignalMask&&) = delete;
    ScopedSignalMask& operator=(ScopedSignalMask&&) = delete;

    [[nodiscard]] bool installed() const noexcept { return m_installed; }
    [[nodiscard]] int errorCode() const noexcept { return m_error; }
    [[nodiscard]] const sigset_t& masked() const noexcept { return m_masked; }

private:
    sigset_t m_masked {};
    sigset_t m_oldMask {};
    bool m_installed = false;
    int m_error = 0;
};

#if defined(NODETOOL_TIMELINE_RENDER_USE_KQUEUE)
void pollPendingBlockedSignals(const std::shared_ptr<RenderCancelState>& state)
{
    while (!state->stopping.load(std::memory_order_acquire)) {
        for (const int sig : {SIGTERM, SIGINT}) {
            sigset_t pending;
            sigemptyset(&pending);
            if (::sigpending(&pending) == 0 && sigismember(&pending, sig) == 1) {
                int expected = 0;
                (void)state->receivedSignal.compare_exchange_strong(
                    expected, sig, std::memory_order_acq_rel);
                state->cancelRequested.store(true, std::memory_order_release);
                drainPendingBlockedSignal(sig);
            }
        }
        std::this_thread::sleep_for(std::chrono::milliseconds(10));
    }
}
#else
void pollSigtimedwaitBlockedSignals(sigset_t mask, const std::shared_ptr<RenderCancelState>& state)
{
    while (!state->stopping.load(std::memory_order_acquire)) {
        struct timespec ts {0, 10'000'000};
        const int sig = ::sigtimedwait(&mask, nullptr, &ts);
        if (sig > 0) {
            int expected = 0;
            (void)state->receivedSignal.compare_exchange_strong(
                expected, sig, std::memory_order_acq_rel);
            state->cancelRequested.store(true, std::memory_order_release);
        } else if (sig < 0 && errno != EAGAIN && errno != EINTR) {
            const int err = errno;
            int expectedErr = 0;
            (void)state->watcherError.compare_exchange_strong(
                expectedErr, err, std::memory_order_acq_rel);
            state->watcherFailed.store(true, std::memory_order_release);
            state->cancelRequested.store(true, std::memory_order_release);
            std::this_thread::sleep_for(std::chrono::milliseconds(10));
        }
    }
}
#endif

// Thread affinity: main thread owns construction/destruction and m_initError;
// m_watcher runs one background POSIX signal-monitoring thread sharing
// lock-free RenderCancelState atomics (Rules 1, 6, 9, 12, 13, 14).
// Signals remain blocked until destructor completion so repeated termination
// signals cannot bypass AtomicOutputFile / QTemporaryDir cleanup. Initialization
// failures populate m_initError so main() aborts cleanly; permanent watcher
// errors publish watcherFailed + cancelRequested and retain bounded fallback
// polling so blocked signals never lose their consumer.
class ScopedSignalWatcher final {
public:
    ScopedSignalWatcher()
        : m_state(std::make_shared<RenderCancelState>())
    {
        if (!m_signalMask.installed()) {
            const int err = m_signalMask.errorCode();
            m_initError = "pthread_sigmask(SIG_BLOCK) failed (err=" + std::to_string(err) + ")";
            m_state->watcherError.store(err, std::memory_order_release);
            m_state->watcherFailed.store(true, std::memory_order_release);
            m_state->cancelRequested.store(true, std::memory_order_release);
            return;
        }
        try {
#if defined(NODETOOL_TIMELINE_RENDER_USE_KQUEUE)
            m_kq.reset(::kqueue());
            if (m_kq.valid() && ::fcntl(m_kq.get(), F_SETFD, FD_CLOEXEC) != 0) {
                m_kq.reset();
            }
            if (m_kq.valid()) {
                std::array<struct kevent, 3> changes {};
                EV_SET(&changes[0], SIGTERM, EVFILT_SIGNAL, EV_ADD | EV_ENABLE | EV_CLEAR, 0, 0, nullptr);
                EV_SET(&changes[1], SIGINT, EVFILT_SIGNAL, EV_ADD | EV_ENABLE | EV_CLEAR, 0, 0, nullptr);
                EV_SET(&changes[2], 1, EVFILT_USER, EV_ADD | EV_ENABLE | EV_CLEAR, 0, 0, nullptr);
                if (::kevent(m_kq.get(), changes.data(), static_cast<int>(changes.size()), nullptr, 0, nullptr) != 0) {
                    m_kq.reset();
                }
            }
            // Catch any signal that arrived between pthread_sigmask and kevent setup.
            for (const int sig : {SIGTERM, SIGINT}) {
                sigset_t pending;
                sigemptyset(&pending);
                if (::sigpending(&pending) == 0 && sigismember(&pending, sig) == 1) {
                    int expected = 0;
                    (void)m_state->receivedSignal.compare_exchange_strong(expected, sig, std::memory_order_acq_rel);
                    m_state->cancelRequested.store(true, std::memory_order_release);
                    drainPendingBlockedSignal(sig);
                }
            }
            const int kqFd = m_kq.get();
            auto state = m_state;
            if (kqFd >= 0) {
                m_watcher = std::jthread([kqFd, state = std::move(state)]() {
                    try {
                        while (!state->stopping.load(std::memory_order_acquire)) {
                            struct kevent ev {};
                            struct timespec timeout {0, 250'000'000};
                            const int n = ::kevent(kqFd, nullptr, 0, &ev, 1, &timeout);
                            if (n < 0) {
                                if (errno == EINTR) {
                                    continue;
                                }
                                const int err = errno;
                                int expectedErr = 0;
                                (void)state->watcherError.compare_exchange_strong(
                                    expectedErr, err, std::memory_order_acq_rel);
                                state->watcherFailed.store(true, std::memory_order_release);
                                state->cancelRequested.store(true, std::memory_order_release);
                                pollPendingBlockedSignals(state);
                                return;
                            }
                            if (n == 0) {
                                continue;
                            }
                            if (ev.filter == EVFILT_USER) {
                                if (state->stopping.load(std::memory_order_acquire)) {
                                    return;
                                }
                                continue;
                            }
                            if (ev.filter == EVFILT_SIGNAL) {
                                const int sig = static_cast<int>(ev.ident);
                                int expected = 0;
                                (void)state->receivedSignal.compare_exchange_strong(
                                    expected, sig, std::memory_order_acq_rel);
                                state->cancelRequested.store(true, std::memory_order_release);
                                drainPendingBlockedSignal(sig);
                            }
                        }
                    } catch (...) {
                        state->watcherFailed.store(true, std::memory_order_release);
                        state->cancelRequested.store(true, std::memory_order_release);
                    }
                });
            } else {
                // Bounded fallback if kqueue() failed so signals stay consumed and
                // destructor join never blocks.
                m_watcher = std::jthread([state = std::move(state)]() {
                    try {
                        pollPendingBlockedSignals(state);
                    } catch (...) {
                        state->watcherFailed.store(true, std::memory_order_release);
                        state->cancelRequested.store(true, std::memory_order_release);
                    }
                });
            }
#elif defined(__linux__)
            const sigset_t mask = m_signalMask.masked();
            m_sigFd.reset(::signalfd(-1, &mask, SFD_NONBLOCK | SFD_CLOEXEC));
            m_wakeFd.reset(::eventfd(0, EFD_NONBLOCK | EFD_CLOEXEC));
            if (!m_sigFd.valid() || !m_wakeFd.valid()) {
                m_sigFd.reset();
                m_wakeFd.reset();
                auto state = m_state;
                m_watcher = std::jthread([mask, state = std::move(state)]() {
                    try {
                        pollSigtimedwaitBlockedSignals(mask, state);
                    } catch (...) {
                        state->watcherFailed.store(true, std::memory_order_release);
                        state->cancelRequested.store(true, std::memory_order_release);
                    }
                });
                return;
            }
            const int sigFd = m_sigFd.get();
            const int wakeFd = m_wakeFd.get();
            auto state = m_state;
            m_watcher = std::jthread([sigFd, wakeFd, mask, state = std::move(state)]() {
                try {
                    std::array<struct pollfd, 2> fds {};
                    fds[0] = {sigFd, POLLIN, 0};
                    fds[1] = {wakeFd, POLLIN, 0};
                    while (!state->stopping.load(std::memory_order_acquire)) {
                        const int n = ::poll(fds.data(), static_cast<nfds_t>(fds.size()), 250);
                        if (n < 0) {
                            if (errno == EINTR) {
                                continue;
                            }
                            const int err = errno;
                            int expectedErr = 0;
                            (void)state->watcherError.compare_exchange_strong(
                                expectedErr, err, std::memory_order_acq_rel);
                            state->watcherFailed.store(true, std::memory_order_release);
                            state->cancelRequested.store(true, std::memory_order_release);
                            pollSigtimedwaitBlockedSignals(mask, state);
                            return;
                        }
                        if (n == 0) {
                            continue;
                        }
                        const auto wakeRevents = static_cast<unsigned>(fds[1].revents);
                        if ((wakeRevents & static_cast<unsigned>(POLLIN)) != 0u) {
                            if (state->stopping.load(std::memory_order_acquire)) {
                                return;
                            }
                        } else if ((wakeRevents & static_cast<unsigned>(POLLHUP | POLLERR | POLLNVAL)) != 0u) {
                            if (state->stopping.load(std::memory_order_acquire)) {
                                return;
                            }
                            int expectedErr = 0;
                            (void)state->watcherError.compare_exchange_strong(
                                expectedErr, EIO, std::memory_order_acq_rel);
                            state->watcherFailed.store(true, std::memory_order_release);
                            state->cancelRequested.store(true, std::memory_order_release);
                            pollSigtimedwaitBlockedSignals(mask, state);
                            return;
                        }
                        const auto sigRevents = static_cast<unsigned>(fds[0].revents);
                        if ((sigRevents & static_cast<unsigned>(POLLIN)) != 0u) {
                            struct signalfd_siginfo si {};
                            while (::read(sigFd, &si, sizeof(si)) == static_cast<ssize_t>(sizeof(si))) {
                                const int sig = static_cast<int>(si.ssi_signo);
                                int expected = 0;
                                (void)state->receivedSignal.compare_exchange_strong(
                                    expected, sig, std::memory_order_acq_rel);
                                state->cancelRequested.store(true, std::memory_order_release);
                            }
                        } else if ((sigRevents & static_cast<unsigned>(POLLHUP | POLLERR | POLLNVAL)) != 0u) {
                            int expectedErr = 0;
                            (void)state->watcherError.compare_exchange_strong(
                                expectedErr, EIO, std::memory_order_acq_rel);
                            state->watcherFailed.store(true, std::memory_order_release);
                            state->cancelRequested.store(true, std::memory_order_release);
                            pollSigtimedwaitBlockedSignals(mask, state);
                            return;
                        }
                    }
                } catch (...) {
                    state->watcherFailed.store(true, std::memory_order_release);
                    state->cancelRequested.store(true, std::memory_order_release);
                }
            });
#else
            const sigset_t mask = m_signalMask.masked();
            auto state = m_state;
            m_watcher = std::jthread([mask, state = std::move(state)]() {
                try {
                    pollSigtimedwaitBlockedSignals(mask, state);
                } catch (...) {
                    state->watcherFailed.store(true, std::memory_order_release);
                    state->cancelRequested.store(true, std::memory_order_release);
                }
            });
#endif
        } catch (const std::exception& ex) {
            m_initError = std::string("failed to start POSIX signal watcher thread: ") + ex.what();
            m_state->watcherFailed.store(true, std::memory_order_release);
            m_state->cancelRequested.store(true, std::memory_order_release);
        }
    }

    ~ScopedSignalWatcher() noexcept
    {
        m_state->stopping.store(true, std::memory_order_release);
#if defined(NODETOOL_TIMELINE_RENDER_USE_KQUEUE)
        if (m_kq.valid()) {
            struct kevent trigger {};
            EV_SET(&trigger, 1, EVFILT_USER, 0, NOTE_TRIGGER, 0, nullptr);
            (void)::kevent(m_kq.get(), &trigger, 1, nullptr, 0, nullptr);
        }
        if (m_watcher.joinable()) {
            m_watcher.join();
        }
        m_kq.reset();
#elif defined(__linux__)
        if (m_wakeFd.valid()) {
            const std::uint64_t one = 1;
            ssize_t rc = 0;
            do {
                rc = ::write(m_wakeFd.get(), &one, sizeof(one));
            } while (rc < 0 && errno == EINTR);
        }
        if (m_watcher.joinable()) {
            m_watcher.join();
        }
        if (m_sigFd.valid()) {
            struct signalfd_siginfo si {};
            while (::read(m_sigFd.get(), &si, sizeof(si)) == static_cast<ssize_t>(sizeof(si))) {
            }
        }
        m_wakeFd.reset();
        m_sigFd.reset();
#else
        if (m_watcher.joinable()) {
            m_watcher.join();
        }
#endif
    }

    ScopedSignalWatcher(const ScopedSignalWatcher&) = delete;
    ScopedSignalWatcher& operator=(const ScopedSignalWatcher&) = delete;
    ScopedSignalWatcher(ScopedSignalWatcher&&) = delete;
    ScopedSignalWatcher& operator=(ScopedSignalWatcher&&) = delete;

    [[nodiscard]] bool ok() const noexcept { return m_initError.empty(); }
    [[nodiscard]] const std::string& initError() const noexcept { return m_initError; }
    [[nodiscard]] bool watcherFailed() const noexcept { return m_state->watcherFailed.load(std::memory_order_acquire); }
    [[nodiscard]] int watcherError() const noexcept { return m_state->watcherError.load(std::memory_order_acquire); }
    [[nodiscard]] int receivedSignal() const noexcept { return m_state->receivedSignal.load(std::memory_order_acquire); }
    [[nodiscard]] std::atomic<bool>* cancelFlag() const noexcept { return &m_state->cancelRequested; }

private:
    // Declared first so m_watcher joins and fds close before m_signalMask
    // drains pending signals and restores the prior thread mask.
    ScopedSignalMask m_signalMask;
#if defined(NODETOOL_TIMELINE_RENDER_USE_KQUEUE)
    ScopedFd m_kq;
#elif defined(__linux__)
    ScopedFd m_sigFd;
    ScopedFd m_wakeFd;
#endif
    // Shared with m_watcher thread (Rules 1, 12).
    std::shared_ptr<RenderCancelState> m_state;
    std::string m_initError;
    std::jthread m_watcher;
};
#else
// Thread affinity: main thread only. Invocation-scoped cancellation holder on
// Windows (no POSIX signals; single-threaded value ownership, Rule 1).
class ScopedSignalWatcher final {
public:
    ScopedSignalWatcher() noexcept = default;
    ~ScopedSignalWatcher() noexcept = default;
    ScopedSignalWatcher(const ScopedSignalWatcher&) = delete;
    ScopedSignalWatcher& operator=(const ScopedSignalWatcher&) = delete;
    ScopedSignalWatcher(ScopedSignalWatcher&&) = delete;
    ScopedSignalWatcher& operator=(ScopedSignalWatcher&&) = delete;

    [[nodiscard]] bool ok() const noexcept { return true; }
    [[nodiscard]] const std::string& initError() const noexcept { return m_initError; }
    [[nodiscard]] bool watcherFailed() const noexcept { return false; }
    [[nodiscard]] int watcherError() const noexcept { return 0; }
    [[nodiscard]] int receivedSignal() const noexcept { return 0; }
    [[nodiscard]] std::atomic<bool>* cancelFlag() noexcept { return &m_state.cancelRequested; }

private:
    RenderCancelState m_state;
    std::string m_initError;
};

// Thread affinity: main thread only. Non-copyable, non-movable RAII wrapper for
// one Win32 HANDLE (Rule 6).
class ScopedWinHandle final {
public:
    explicit ScopedWinHandle(HANDLE h = INVALID_HANDLE_VALUE) noexcept : m_handle(h) {}
    ~ScopedWinHandle() noexcept
    {
        if (valid()) {
            (void)::CloseHandle(m_handle);
            m_handle = INVALID_HANDLE_VALUE;
        }
    }

    ScopedWinHandle(const ScopedWinHandle&) = delete;
    ScopedWinHandle& operator=(const ScopedWinHandle&) = delete;
    ScopedWinHandle(ScopedWinHandle&&) = delete;
    ScopedWinHandle& operator=(ScopedWinHandle&&) = delete;

    [[nodiscard]] HANDLE get() const noexcept { return m_handle; }
    [[nodiscard]] bool valid() const noexcept { return m_handle != INVALID_HANDLE_VALUE && m_handle != nullptr; }

    bool closeChecked() noexcept
    {
        if (!valid()) {
            return true;
        }
        const HANDLE h = m_handle;
        m_handle = INVALID_HANDLE_VALUE;
        return ::CloseHandle(h) != 0;
    }

private:
    HANDLE m_handle = INVALID_HANDLE_VALUE;
};
#endif

int ffmpegInterruptCallback(void* opaque) noexcept
{
    return isCancelRequested(static_cast<const std::atomic<bool>*>(opaque)) ? 1 : 0;
}

// FFmpeg's Windows file protocol decodes narrow filenames as UTF-8 via
// MultiByteToWideChar(CP_UTF8), while POSIX syscalls use native filesystem
// encoding (ASTRA-R4-OTH-24).
QByteArray encodePathForFfmpeg(const QString& path)
{
#ifdef _WIN32
    return path.toUtf8();
#else
    return QFile::encodeName(path);
#endif
}

// Exclusively creates a unique temporary file in `dirPath` (O_CREAT | O_EXCL on
// POSIX, CREATE_NEW on Windows) so callers never overwrite or later delete a
// pre-existing file created by another process (ASTRA-R3-OTH-10).
bool reserveExclusiveTempFile(const QString& dirPath,
                              const QString& baseName,
                              QString& reservedPathOut,
                              QString& errorOut)
{
    const qint64 pid = QCoreApplication::applicationPid();
    const QDir dir(dirPath);
    constexpr int kMaxAttempts = 64;
    for (int attempt = 0; attempt < kMaxAttempts; ++attempt) {
        const quint64 nonce = QRandomGenerator::system()->generate64();
        const QString candidate = dir.filePath(
            QStringLiteral(".%1.%2.%3.tmp")
                .arg(baseName)
                .arg(pid)
                .arg(nonce, 16, 16, QLatin1Char('0')));
#ifndef _WIN32
        const QByteArray candidateNative = QFile::encodeName(candidate);
        int rawFd = -1;
        do {
            rawFd = ::open(candidateNative.constData(), O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC, 0600);
        } while (rawFd < 0 && errno == EINTR);
        if (rawFd < 0) {
            if (errno == EEXIST) {
                continue;
            }
            errorOut = QStringLiteral("open(%1, O_CREAT|O_EXCL): %2")
                           .arg(candidate, QString::fromLocal8Bit(std::strerror(errno)));
            return false;
        }
        ScopedFd fd(rawFd);
        if (fd.closeChecked() < 0) {
            const int closeErr = errno;
            (void)::unlink(candidateNative.constData());
            errorOut = QStringLiteral("close(%1): %2")
                           .arg(candidate, QString::fromLocal8Bit(std::strerror(closeErr)));
            return false;
        }
        reservedPathOut = candidate;
        return true;
#else
        const std::wstring candidateWide = candidate.toStdWString();
        ScopedWinHandle handle(::CreateFileW(candidateWide.c_str(),
                                             GENERIC_WRITE,
                                             0,
                                             nullptr,
                                             CREATE_NEW,
                                             FILE_ATTRIBUTE_NORMAL,
                                             nullptr));
        if (!handle.valid()) {
            const DWORD err = ::GetLastError();
            if (err == ERROR_FILE_EXISTS) {
                continue;
            }
            errorOut = QStringLiteral("CreateFileW(%1, CREATE_NEW) failed (err=%2)")
                           .arg(candidate)
                           .arg(static_cast<qulonglong>(err));
            return false;
        }
        if (!handle.closeChecked()) {
            const DWORD err = ::GetLastError();
            (void)::DeleteFileW(candidateWide.c_str());
            errorOut = QStringLiteral("CloseHandle(%1) failed (err=%2)")
                           .arg(candidate)
                           .arg(static_cast<qulonglong>(err));
            return false;
        }
        reservedPathOut = candidate;
        return true;
#endif
    }
    errorOut = QStringLiteral("Failed to reserve a unique temporary file in %1 after %2 attempts")
                   .arg(dirPath)
                   .arg(kMaxAttempts);
    return false;
}

// Thread affinity: main thread only. Exclusively reserves one sibling temporary
// output file (O_CREAT | O_EXCL / CREATE_NEW), flushes/fsyncs it, atomically
// renames it into place, and fsyncs the parent directory on POSIX. Unlinks the
// temp path on unwind ONLY if this instance created it and has not published it
// (OP56-R5, TR-LOCK-1, ASTRA-R3-OTH-10, ASTRA-R3-OTH-11).
class AtomicOutputFile final {
public:
    AtomicOutputFile(const QString& finalPath, const std::atomic<bool>* cancelFlag)
        : m_finalPath(finalPath)
        , m_cancelFlag(cancelFlag)
    {
    }

    ~AtomicOutputFile()
    {
        if (m_ownsTempFile && !m_published && !m_tempPath.isEmpty()) {
            QFile::remove(m_tempPath);
        }
    }

    AtomicOutputFile(const AtomicOutputFile&) = delete;
    AtomicOutputFile& operator=(const AtomicOutputFile&) = delete;
    AtomicOutputFile(AtomicOutputFile&&) = delete;
    AtomicOutputFile& operator=(AtomicOutputFile&&) = delete;

    bool prepare(QString& errorOut)
    {
        if (m_ownsTempFile) {
            return true;
        }
        const QFileInfo fi(m_finalPath);
        QString reserved;
        if (!reserveExclusiveTempFile(fi.absolutePath(), fi.fileName(), reserved, errorOut)) {
            return false;
        }
        m_tempPath = std::move(reserved);
        m_ownsTempFile = true;
        return true;
    }

    [[nodiscard]] const QString& tempPath() const noexcept { return m_tempPath; }
    [[nodiscard]] const QString& finalPath() const noexcept { return m_finalPath; }

    bool syncAndCommit(QString& errorOut)
    {
        if (!m_ownsTempFile || m_tempPath.isEmpty()) {
            errorOut = QStringLiteral("temporary output file was not reserved");
            return false;
        }
        if (isCancelRequested(m_cancelFlag)) {
            errorOut = QStringLiteral("cancelled");
            return false;
        }

#ifndef _WIN32
        const QByteArray tmpPathNative = QFile::encodeName(m_tempPath);
        const QByteArray finalPathNative = QFile::encodeName(m_finalPath);

        ScopedFd fd(::open(tmpPathNative.constData(), O_RDWR | O_CLOEXEC));
        if (!fd.valid()) {
            errorOut = QStringLiteral("open(%1) for fsync: %2")
                           .arg(m_tempPath, QString::fromLocal8Bit(std::strerror(errno)));
            return false;
        }
        int syncRc = 0;
        do {
            syncRc = ::fsync(fd.get());
        } while (syncRc < 0 && errno == EINTR);
        if (syncRc < 0) {
            errorOut = QStringLiteral("fsync(%1): %2")
                           .arg(m_tempPath, QString::fromLocal8Bit(std::strerror(errno)));
            return false;
        }
        if (fd.closeChecked() < 0) {
            errorOut = QStringLiteral("close(%1): %2")
                           .arg(m_tempPath, QString::fromLocal8Bit(std::strerror(errno)));
            return false;
        }

        if (isCancelRequested(m_cancelFlag)) {
            errorOut = QStringLiteral("cancelled");
            return false;
        }

        if (::rename(tmpPathNative.constData(), finalPathNative.constData()) != 0) {
            errorOut = QStringLiteral("rename(%1 -> %2): %3")
                           .arg(m_tempPath, m_finalPath, QString::fromLocal8Bit(std::strerror(errno)));
            return false;
        }

        // The output is now published at m_finalPath; never attempt to unlink
        // m_tempPath even if post-publication directory fsync fails.
        m_published = true;
        m_ownsTempFile = false;

        // Synchronize the containing directory so the rename survives power
        // loss on POSIX filesystems that support directory fsync (ASTRA-R3-OTH-11).
        const QString parentDir = QFileInfo(m_finalPath).absolutePath();
        const QByteArray parentDirNative = QFile::encodeName(parentDir);
        unsigned int openDirFlags = static_cast<unsigned int>(O_RDONLY) | static_cast<unsigned int>(O_CLOEXEC);
#ifdef O_DIRECTORY
        openDirFlags |= static_cast<unsigned int>(O_DIRECTORY);
#endif
        ScopedFd dirFd(::open(parentDirNative.constData(), static_cast<int>(openDirFlags)));
        if (!dirFd.valid()) {
            errorOut = QStringLiteral("post-publish durability failure: open parent dir(%1): %2")
                           .arg(parentDir, QString::fromLocal8Bit(std::strerror(errno)));
            return false;
        }
        int dirSyncRc = 0;
        do {
            dirSyncRc = ::fsync(dirFd.get());
        } while (dirSyncRc < 0 && errno == EINTR);
        if (dirSyncRc < 0) {
            const int dirErr = errno;
            if (dirErr != EINVAL && dirErr != EROFS && dirErr != EBADF
#ifdef ENOTSUP
                && dirErr != ENOTSUP
#endif
#ifdef EOPNOTSUPP
                && dirErr != EOPNOTSUPP
#endif
            ) {
                errorOut = QStringLiteral("post-publish durability failure: fsync parent dir(%1): %2")
                               .arg(parentDir, QString::fromLocal8Bit(std::strerror(dirErr)));
                return false;
            }
        }
        if (dirFd.closeChecked() < 0) {
            errorOut = QStringLiteral("post-publish durability failure: close parent dir(%1): %2")
                           .arg(parentDir, QString::fromLocal8Bit(std::strerror(errno)));
            return false;
        }
#else
        const std::wstring tmpWide = m_tempPath.toStdWString();
        const std::wstring finalWide = m_finalPath.toStdWString();

        ScopedWinHandle handle(::CreateFileW(tmpWide.c_str(),
                                             GENERIC_READ | GENERIC_WRITE,
                                             0,
                                             nullptr,
                                             OPEN_EXISTING,
                                             FILE_ATTRIBUTE_NORMAL,
                                             nullptr));
        if (!handle.valid()) {
            errorOut = QStringLiteral("CreateFileW(%1) for flush failed (err=%2)")
                           .arg(m_tempPath)
                           .arg(static_cast<qulonglong>(::GetLastError()));
            return false;
        }
        if (::FlushFileBuffers(handle.get()) == 0) {
            errorOut = QStringLiteral("FlushFileBuffers(%1) failed (err=%2)")
                           .arg(m_tempPath)
                           .arg(static_cast<qulonglong>(::GetLastError()));
            return false;
        }
        if (!handle.closeChecked()) {
            errorOut = QStringLiteral("CloseHandle(%1) failed (err=%2)")
                           .arg(m_tempPath)
                           .arg(static_cast<qulonglong>(::GetLastError()));
            return false;
        }

        if (isCancelRequested(m_cancelFlag)) {
            errorOut = QStringLiteral("cancelled");
            return false;
        }

        if (::MoveFileExW(tmpWide.c_str(),
                          finalWide.c_str(),
                          MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH) == 0) {
            errorOut = QStringLiteral("MoveFileExW(%1 -> %2) failed (err=%3)")
                           .arg(m_tempPath, m_finalPath)
                           .arg(static_cast<qulonglong>(::GetLastError()));
            return false;
        }
        m_published = true;
        m_ownsTempFile = false;
#endif

        return true;
    }

private:
    QString m_finalPath;
    QString m_tempPath;
    const std::atomic<bool>* m_cancelFlag = nullptr;
    bool m_ownsTempFile = false;
    bool m_published = false;
};

bool verifyWritableDirectory(const QString& dirPath, QString& errorOut)
{
    const QFileInfo info(dirPath);
    if (info.exists() && !info.isDir()) {
        errorOut = QStringLiteral("Output path exists and is not a directory: %1").arg(dirPath);
        return false;
    }
    if (!QDir().mkpath(dirPath)) {
        errorOut = QStringLiteral("Failed to create output directory: %1").arg(dirPath);
        return false;
    }
    QString probePath;
    QString probeErr;
    if (!reserveExclusiveTempFile(dirPath, QStringLiteral("nodetool-write-probe"), probePath, probeErr)) {
        errorOut = QStringLiteral("Output directory is not writable (%1): %2").arg(dirPath, probeErr);
        return false;
    }
    QFile::remove(probePath);
    return true;
}

// ---------------------------------------------------------------------------
// RAII deleters for FFmpeg C resources (native/AGENTS.md Rules 5, 6 & 9)
// ---------------------------------------------------------------------------

// Thread affinity: main thread only (stateless custom deleter for AVCodecContext).
struct AvCodecContextDeleter {
    void operator()(AVCodecContext* ctx) const noexcept { avcodec_free_context(&ctx); }
};
constexpr bool hasFlag(int flags, int mask) noexcept
{
    return (static_cast<unsigned int>(flags) & static_cast<unsigned int>(mask)) != 0u;
}

void setFlag(int& flags, int mask) noexcept
{
    flags = static_cast<int>(static_cast<unsigned int>(flags) | static_cast<unsigned int>(mask));
}

// Thread affinity: main thread only (stateless custom deleter for AVFormatContext).
struct AvFormatContextDeleter {
    void operator()(AVFormatContext* ctx) const noexcept
    {
        if (ctx != nullptr) {
            if (ctx->pb != nullptr && (ctx->oformat == nullptr || !hasFlag(ctx->oformat->flags, AVFMT_NOFILE))) {
                avio_closep(&ctx->pb);
            }
            avformat_free_context(ctx);
        }
    }
};
// Thread affinity: main thread only (stateless custom deleter for AVFrame).
struct AvFrameDeleter {
    void operator()(AVFrame* frame) const noexcept { av_frame_free(&frame); }
};
// Thread affinity: main thread only (stateless custom deleter for AVPacket).
struct AvPacketDeleter {
    void operator()(AVPacket* pkt) const noexcept { av_packet_free(&pkt); }
};
// Thread affinity: main thread only (stateless custom deleter for SwrContext).
struct SwrContextDeleter {
    void operator()(SwrContext* swr) const noexcept { swr_free(&swr); }
};
// Thread affinity: main thread only (stateless custom deleter for AVAudioFifo).
struct AudioFifoDeleter {
    void operator()(AVAudioFifo* fifo) const noexcept { av_audio_fifo_free(fifo); }
};

using CodecPtr = std::unique_ptr<AVCodecContext, AvCodecContextDeleter>;
using FormatPtr = std::unique_ptr<AVFormatContext, AvFormatContextDeleter>;
using FramePtr = std::unique_ptr<AVFrame, AvFrameDeleter>;
using PacketPtr = std::unique_ptr<AVPacket, AvPacketDeleter>;
using SwrPtr = std::unique_ptr<SwrContext, SwrContextDeleter>;
using AudioFifoPtr = std::unique_ptr<AVAudioFifo, AudioFifoDeleter>;

QString avErrorString(int errnum)
{
    std::array<char, AV_ERROR_MAX_STRING_SIZE> buf{};
    av_strerror(errnum, buf.data(), buf.size());
    return QString::fromUtf8(buf.data());
}

QString sha256Hex(const QByteArray& bytes)
{
    return QString::fromLatin1(QCryptographicHash::hash(bytes, QCryptographicHash::Sha256).toHex());
}

// ---------------------------------------------------------------------------
// Real open + encode + mux FFmpeg probes
// ---------------------------------------------------------------------------

// Thread affinity: main thread only (immutable probe specification value).
struct VideoProbeSpec {
    QString id;
    QString container;
    QString extension;
    QString videoCodecName;
    AVPixelFormat pixelFormat = AV_PIX_FMT_YUV420P;
    bool withAlpha = false;
    QString audioCodecName;
    int width = 128;
    int height = 128;
    int fps = 24;
    int frameCount = 8;
    int sampleRate = 48000;
    std::vector<std::pair<std::string, std::string>> videoOptions;
};

// Thread affinity: main thread only (immutable probe specification value).
struct AudioProbeSpec {
    QString id;
    QString container;
    QString extension;
    QString audioCodecName;
    int sampleRate = 48000;
    int64_t totalSamples = 16384;
};

AVSampleFormat chooseSupportedSampleFormat(AVCodecContext* ctx, const AVCodec* codec)
{
    const void* rawFormats = nullptr;
    int count = 0;
    if (avcodec_get_supported_config(ctx, codec, AV_CODEC_CONFIG_SAMPLE_FORMAT, 0, &rawFormats, &count) >= 0 &&
        rawFormats != nullptr && count > 0) {
        const auto* formats = static_cast<const AVSampleFormat*>(rawFormats);
        return formats[0];
    }
    return AV_SAMPLE_FMT_FLTP;
}

bool drainEncoder(AVCodecContext* codecCtx,
                  AVFormatContext* fmtCtx,
                  AVStream* stream,
                  AVPacket* pkt,
                  int& packetCount,
                  const std::atomic<bool>* cancelFlag,
                  QString& errorOut)
{
    for (;;) {
        if (isCancelRequested(cancelFlag)) {
            errorOut = QStringLiteral("cancelled");
            return false;
        }
        const int rc = avcodec_receive_packet(codecCtx, pkt);
        if (rc == AVERROR(EAGAIN) || rc == AVERROR_EOF) {
            return true;
        }
        if (rc < 0) {
            errorOut = QStringLiteral("avcodec_receive_packet: %1").arg(avErrorString(rc));
            return false;
        }
        if (codecCtx->codec_type == AVMEDIA_TYPE_VIDEO && pkt->duration <= 0) {
            pkt->duration = 1;
        }
        av_packet_rescale_ts(pkt, codecCtx->time_base, stream->time_base);
        pkt->stream_index = stream->index;
        const int writeRc = av_interleaved_write_frame(fmtCtx, pkt);
        av_packet_unref(pkt);
        if (writeRc < 0) {
            errorOut = QStringLiteral("av_interleaved_write_frame: %1").arg(avErrorString(writeRc));
            return false;
        }
        ++packetCount;
    }
}

void fillSyntheticVideoFrame(AVFrame* frame, int frameIdx)
{
    const int w = frame->width;
    const int h = frame->height;
    if (frame->format == AV_PIX_FMT_YUV420P || frame->format == AV_PIX_FMT_YUVA420P) {
        for (int y = 0; y < h; ++y) {
            auto* row = frame->data[0] + static_cast<std::ptrdiff_t>(y) * frame->linesize[0];
            for (int x = 0; x < w; ++x) {
                row[x] = static_cast<uint8_t>(16 + ((x + y + frameIdx * 7) % 219));
            }
        }
        for (int y = 0; y < h / 2; ++y) {
            auto* uRow = frame->data[1] + static_cast<std::ptrdiff_t>(y) * frame->linesize[1];
            auto* vRow = frame->data[2] + static_cast<std::ptrdiff_t>(y) * frame->linesize[2];
            for (int x = 0; x < w / 2; ++x) {
                uRow[x] = static_cast<uint8_t>(96 + ((x + frameIdx * 3) % 64));
                vRow[x] = static_cast<uint8_t>(96 + ((y + frameIdx * 5) % 64));
            }
        }
        if (frame->format == AV_PIX_FMT_YUVA420P) {
            for (int y = 0; y < h; ++y) {
                auto* aRow = frame->data[3] + static_cast<std::ptrdiff_t>(y) * frame->linesize[3];
                for (int x = 0; x < w; ++x) {
                    if (x < w / 3) {
                        aRow[x] = 0;
                    } else if (x < (2 * w) / 3) {
                        aRow[x] = 128;
                    } else {
                        aRow[x] = 255;
                    }
                }
            }
        }
    } else if (frame->format == AV_PIX_FMT_NV12) {
        for (int y = 0; y < h; ++y) {
            auto* row = frame->data[0] + static_cast<std::ptrdiff_t>(y) * frame->linesize[0];
            for (int x = 0; x < w; ++x) {
                row[x] = static_cast<uint8_t>(16 + ((x + y + frameIdx * 7) % 219));
            }
        }
        for (int y = 0; y < h / 2; ++y) {
            auto* uvRow = frame->data[1] + static_cast<std::ptrdiff_t>(y) * frame->linesize[1];
            for (int x = 0; x < w / 2; ++x) {
                const auto off = static_cast<std::ptrdiff_t>(x) * 2;
                uvRow[off] = static_cast<uint8_t>(96 + ((x + frameIdx * 3) % 64));
                uvRow[off + 1] = static_cast<uint8_t>(96 + ((y + frameIdx * 5) % 64));
            }
        }
    } else if (frame->format == AV_PIX_FMT_YUVA444P10LE) {
        for (int y = 0; y < h; ++y) {
            auto* yRow = reinterpret_cast<uint16_t*>(frame->data[0] + static_cast<std::ptrdiff_t>(y) * frame->linesize[0]);
            auto* uRow = reinterpret_cast<uint16_t*>(frame->data[1] + static_cast<std::ptrdiff_t>(y) * frame->linesize[1]);
            auto* vRow = reinterpret_cast<uint16_t*>(frame->data[2] + static_cast<std::ptrdiff_t>(y) * frame->linesize[2]);
            auto* aRow = reinterpret_cast<uint16_t*>(frame->data[3] + static_cast<std::ptrdiff_t>(y) * frame->linesize[3]);
            for (int x = 0; x < w; ++x) {
                yRow[x] = static_cast<uint16_t>(64 + ((x * 4 + y * 2 + frameIdx * 16) % 876));
                uRow[x] = static_cast<uint16_t>(384 + ((x + frameIdx * 4) % 256));
                vRow[x] = static_cast<uint16_t>(384 + ((y + frameIdx * 4) % 256));
                if (x < w / 3) {
                    aRow[x] = 0;
                } else if (x < (2 * w) / 3) {
                    aRow[x] = 512;
                } else {
                    aRow[x] = 1023;
                }
            }
        }
    }
}

// Thread affinity: main thread only. Owns SwrContext, AVAudioFifo, and two
// reusable AVFrames to feed one audio stream incrementally so video and audio
// packets interleave via av_compare_ts() (TR-LOCK-3).
class AudioTrackFeeder final {
public:
    AudioTrackFeeder(AVCodecContext* audioCtx,
                     AVFormatContext* fmtCtx,
                     AVStream* audioStream,
                     AVPacket* pkt,
                     int64_t totalSamples,
                     const std::atomic<bool>* cancelFlag)
        : m_audioCtx(audioCtx)
        , m_fmtCtx(fmtCtx)
        , m_audioStream(audioStream)
        , m_pkt(pkt)
        , m_totalSamples(totalSamples)
        , m_cancelFlag(cancelFlag)
        , m_blockSize(audioCtx->frame_size > 0 ? audioCtx->frame_size : 1024)
        , m_variableFrameSize((audioCtx->frame_size <= 0) ||
                              hasFlag(audioCtx->codec->capabilities, AV_CODEC_CAP_VARIABLE_FRAME_SIZE))
        , m_smallLastFrame(hasFlag(audioCtx->codec->capabilities, AV_CODEC_CAP_SMALL_LAST_FRAME))
    {
    }

    AudioTrackFeeder(const AudioTrackFeeder&) = delete;
    AudioTrackFeeder& operator=(const AudioTrackFeeder&) = delete;
    AudioTrackFeeder(AudioTrackFeeder&&) = delete;
    AudioTrackFeeder& operator=(AudioTrackFeeder&&) = delete;
    ~AudioTrackFeeder() = default;

    bool init(QString& errorOut)
    {
        SwrContext* rawSwr = nullptr;
        AVChannelLayout stereo = AV_CHANNEL_LAYOUT_STEREO;
        int rc = swr_alloc_set_opts2(&rawSwr,
                                     &m_audioCtx->ch_layout,
                                     m_audioCtx->sample_fmt,
                                     m_audioCtx->sample_rate,
                                     &stereo,
                                     AV_SAMPLE_FMT_FLT,
                                     m_audioCtx->sample_rate,
                                     0,
                                     nullptr);
        m_swr.reset(rawSwr);
        if (rc < 0 || !m_swr) {
            errorOut = QStringLiteral("swr_alloc_set_opts2: %1").arg(avErrorString(rc));
            return false;
        }
        rc = swr_init(m_swr.get());
        if (rc < 0) {
            errorOut = QStringLiteral("swr_init: %1").arg(avErrorString(rc));
            return false;
        }

        m_fifo.reset(av_audio_fifo_alloc(m_audioCtx->sample_fmt, m_audioCtx->ch_layout.nb_channels, m_blockSize * 2));
        if (!m_fifo) {
            errorOut = QStringLiteral("av_audio_fifo_alloc failed");
            return false;
        }

        if (!allocateReusableFrame(m_convertFrame, errorOut) || !allocateReusableFrame(m_encodeFrame, errorOut)) {
            return false;
        }

        m_interleaved.assign(static_cast<std::size_t>(m_blockSize) * 2u, 0.0f);
        return true;
    }

    [[nodiscard]] int64_t nextPts() const noexcept { return m_nextPts; }
    [[nodiscard]] bool finished() const noexcept { return m_encoderFlushed; }

    bool step(int& audioPacketCount, QString& errorOut)
    {
        if (m_encoderFlushed) {
            return true;
        }
        if (isCancelRequested(m_cancelFlag)) {
            errorOut = QStringLiteral("cancelled");
            return false;
        }

        constexpr double kTwoPi = 6.28318530717958647692;
        while (av_audio_fifo_size(m_fifo.get()) < m_blockSize && !m_swrFlushed) {
            if (isCancelRequested(m_cancelFlag)) {
                errorOut = QStringLiteral("cancelled");
                return false;
            }

            int rc = av_frame_make_writable(m_convertFrame.get());
            if (rc < 0) {
                errorOut = QStringLiteral("av_frame_make_writable (audio convert): %1").arg(avErrorString(rc));
                return false;
            }

            int converted = 0;
            if (m_inputGenerated < m_totalSamples) {
                const int64_t remaining = m_totalSamples - m_inputGenerated;
                const int chunk = static_cast<int>(std::min<int64_t>(m_blockSize, remaining));
                for (int i = 0; i < chunk; ++i) {
                    const double t = static_cast<double>(m_inputGenerated + i) /
                        static_cast<double>(m_audioCtx->sample_rate);
                    const float sample = static_cast<float>(0.25 * std::sin(kTwoPi * 440.0 * t));
                    m_interleaved[static_cast<std::size_t>(i) * 2u] = sample;
                    m_interleaved[static_cast<std::size_t>(i) * 2u + 1u] = sample;
                }
                m_inputGenerated += chunk;

                const uint8_t* srcData[1] = {reinterpret_cast<const uint8_t*>(m_interleaved.data())};
                converted = swr_convert(m_swr.get(), m_convertFrame->data, m_blockSize, srcData, chunk);
                if (converted < 0) {
                    errorOut = QStringLiteral("swr_convert: %1").arg(avErrorString(converted));
                    return false;
                }
            } else {
                // Flush any samples buffered inside SwrContext before flushing the encoder.
                converted = swr_convert(m_swr.get(), m_convertFrame->data, m_blockSize, nullptr, 0);
                if (converted < 0) {
                    errorOut = QStringLiteral("swr_convert (flush): %1").arg(avErrorString(converted));
                    return false;
                }
                if (converted == 0) {
                    m_swrFlushed = true;
                }
            }

            if (converted > 0) {
                const int needed = av_audio_fifo_size(m_fifo.get()) + converted;
                rc = av_audio_fifo_realloc(m_fifo.get(), needed);
                if (rc < 0) {
                    errorOut = QStringLiteral("av_audio_fifo_realloc: %1").arg(avErrorString(rc));
                    return false;
                }
                const int written =
                    av_audio_fifo_write(m_fifo.get(), reinterpret_cast<void**>(m_convertFrame->data), converted);
                if (written < converted) {
                    errorOut = QStringLiteral("av_audio_fifo_write short write (%1 < %2)").arg(written).arg(converted);
                    return false;
                }
            }
        }

        const int available = av_audio_fifo_size(m_fifo.get());
        if (available >= m_blockSize || (m_swrFlushed && available > 0)) {
            const int readSamples = std::min(m_blockSize, available);
            const bool needPad = !m_variableFrameSize && !m_smallLastFrame && readSamples < m_blockSize;
            const int frameSamples = needPad ? m_blockSize : readSamples;

            // Keep nb_samples == m_blockSize during av_frame_make_writable so
            // any copy-on-write buffer reallocation preserves full block capacity.
            m_encodeFrame->nb_samples = m_blockSize;
            int rc = av_frame_make_writable(m_encodeFrame.get());
            if (rc < 0) {
                errorOut = QStringLiteral("av_frame_make_writable (audio encode): %1").arg(avErrorString(rc));
                return false;
            }
            const int popped =
                av_audio_fifo_read(m_fifo.get(), reinterpret_cast<void**>(m_encodeFrame->data), readSamples);
            if (popped != readSamples) {
                errorOut = QStringLiteral("av_audio_fifo_read short read (%1 != %2)").arg(popped).arg(readSamples);
                return false;
            }
            if (frameSamples > readSamples) {
                av_samples_set_silence(m_encodeFrame->data,
                                       readSamples,
                                       frameSamples - readSamples,
                                       m_audioCtx->ch_layout.nb_channels,
                                       m_audioCtx->sample_fmt);
            }
            m_encodeFrame->nb_samples = frameSamples;
            m_encodeFrame->pts = m_nextPts;
            m_encodeFrame->duration = frameSamples;
            m_nextPts += frameSamples;

            rc = avcodec_send_frame(m_audioCtx, m_encodeFrame.get());
            if (rc < 0) {
                errorOut = QStringLiteral("avcodec_send_frame (audio): %1").arg(avErrorString(rc));
                return false;
            }
            return drainEncoder(m_audioCtx, m_fmtCtx, m_audioStream, m_pkt, audioPacketCount, m_cancelFlag, errorOut);
        }

        const int rc = avcodec_send_frame(m_audioCtx, nullptr);
        if (rc < 0 && rc != AVERROR_EOF) {
            errorOut = QStringLiteral("avcodec_send_frame (audio flush): %1").arg(avErrorString(rc));
            return false;
        }
        m_encoderFlushed = true;
        return drainEncoder(m_audioCtx, m_fmtCtx, m_audioStream, m_pkt, audioPacketCount, m_cancelFlag, errorOut);
    }

private:
    bool allocateReusableFrame(FramePtr& outFrame, QString& errorOut) const
    {
        outFrame.reset(av_frame_alloc());
        if (!outFrame) {
            errorOut = QStringLiteral("av_frame_alloc (audio) failed");
            return false;
        }
        outFrame->format = m_audioCtx->sample_fmt;
        outFrame->sample_rate = m_audioCtx->sample_rate;
        outFrame->nb_samples = m_blockSize;
        int rc = av_channel_layout_copy(&outFrame->ch_layout, &m_audioCtx->ch_layout);
        if (rc < 0) {
            errorOut = QStringLiteral("av_channel_layout_copy: %1").arg(avErrorString(rc));
            return false;
        }
        rc = av_frame_get_buffer(outFrame.get(), 0);
        if (rc < 0) {
            errorOut = QStringLiteral("av_frame_get_buffer (audio): %1").arg(avErrorString(rc));
            return false;
        }
        return true;
    }

    AVCodecContext* m_audioCtx = nullptr;
    AVFormatContext* m_fmtCtx = nullptr;
    AVStream* m_audioStream = nullptr;
    AVPacket* m_pkt = nullptr;
    int64_t m_totalSamples = 0;
    const std::atomic<bool>* m_cancelFlag = nullptr;
    int m_blockSize = 1024;
    bool m_variableFrameSize = false;
    bool m_smallLastFrame = false;
    SwrPtr m_swr;
    AudioFifoPtr m_fifo;
    FramePtr m_convertFrame;
    FramePtr m_encodeFrame;
    std::vector<float> m_interleaved;
    int64_t m_inputGenerated = 0;
    int64_t m_nextPts = 0;
    bool m_swrFlushed = false;
    bool m_encoderFlushed = false;
};

QJsonObject runVideoMuxProbe(const VideoProbeSpec& spec,
                             const QString& outDir,
                             bool keepOutput,
                             std::atomic<bool>* cancelFlag)
{
    QJsonObject result{
        {QStringLiteral("id"), spec.id},
        {QStringLiteral("container"), spec.container},
        {QStringLiteral("videoCodec"), spec.videoCodecName},
        {QStringLiteral("audioCodec"), spec.audioCodecName},
        {QStringLiteral("pixelFormat"), QString::fromUtf8(av_get_pix_fmt_name(spec.pixelFormat))},
        {QStringLiteral("withAlpha"), spec.withAlpha},
        {QStringLiteral("available"), false},
        {QStringLiteral("registered"), false},
        {QStringLiteral("opened"), false},
        {QStringLiteral("videoPackets"), 0},
        {QStringLiteral("audioPackets"), 0},
        {QStringLiteral("outputBytes"), 0},
    };

    if (isCancelRequested(cancelFlag)) {
        result.insert(QStringLiteral("error"), QStringLiteral("cancelled"));
        return result;
    }

    const AVCodec* videoEnc = avcodec_find_encoder_by_name(spec.videoCodecName.toUtf8().constData());
    if (videoEnc == nullptr) {
        result.insert(QStringLiteral("error"), QStringLiteral("video_encoder_not_registered"));
        return result;
    }
    const AVCodec* audioEnc = avcodec_find_encoder_by_name(spec.audioCodecName.toUtf8().constData());
    if (audioEnc == nullptr) {
        result.insert(QStringLiteral("error"), QStringLiteral("audio_encoder_not_registered"));
        return result;
    }
    result.insert(QStringLiteral("registered"), true);

    const QString outPath = QDir(outDir).filePath(spec.id + QStringLiteral(".") + spec.extension);
    // Declared before FormatPtr so FFmpeg closes the file handle before ~AtomicOutputFile unlinks .tmp (Rule 1).
    AtomicOutputFile atomicOut(outPath, cancelFlag);
    QString err;
    if (!atomicOut.prepare(err)) {
        result.insert(QStringLiteral("error"), err);
        return result;
    }
    const QByteArray tmpPathFfmpeg = encodePathForFfmpeg(atomicOut.tempPath());

    AVFormatContext* rawFmt = nullptr;
    int rc = avformat_alloc_output_context2(
        &rawFmt, nullptr, spec.container.toUtf8().constData(), tmpPathFfmpeg.constData());
    FormatPtr fmt(rawFmt);
    if (rc < 0 || !fmt) {
        result.insert(QStringLiteral("error"), QStringLiteral("avformat_alloc_output_context2: %1").arg(avErrorString(rc)));
        return result;
    }
    fmt->interrupt_callback = AVIOInterruptCB{&ffmpegInterruptCallback, cancelFlag};

    CodecPtr videoCtx(avcodec_alloc_context3(videoEnc));
    if (!videoCtx) {
        result.insert(QStringLiteral("error"), QStringLiteral("avcodec_alloc_context3 (video) failed"));
        return result;
    }
    videoCtx->width = spec.width;
    videoCtx->height = spec.height;
    videoCtx->pix_fmt = spec.pixelFormat;
    videoCtx->framerate = AVRational{spec.fps, 1};
    videoCtx->time_base = AVRational{1, spec.fps};
    videoCtx->gop_size = spec.fps;
    videoCtx->max_b_frames = 0;
    videoCtx->bit_rate = 1000000;
    videoCtx->color_primaries = AVCOL_PRI_BT709;
    videoCtx->color_trc = AVCOL_TRC_BT709;
    videoCtx->colorspace = AVCOL_SPC_BT709;
    videoCtx->color_range = AVCOL_RANGE_MPEG;
    if (hasFlag(fmt->oformat->flags, AVFMT_GLOBALHEADER)) {
        setFlag(videoCtx->flags, AV_CODEC_FLAG_GLOBAL_HEADER);
    }
    for (const auto& [k, v] : spec.videoOptions) {
        rc = av_opt_set(videoCtx->priv_data, k.c_str(), v.c_str(), 0);
        if (rc < 0) {
            result.insert(QStringLiteral("error"),
                          QStringLiteral("av_opt_set(%1=%2): %3")
                              .arg(QString::fromStdString(k), QString::fromStdString(v), avErrorString(rc)));
            return result;
        }
    }

    rc = avcodec_open2(videoCtx.get(), videoEnc, nullptr);
    if (rc < 0) {
        result.insert(QStringLiteral("error"), QStringLiteral("avcodec_open2 (video): %1").arg(avErrorString(rc)));
        return result;
    }

    CodecPtr audioCtx(avcodec_alloc_context3(audioEnc));
    if (!audioCtx) {
        result.insert(QStringLiteral("error"), QStringLiteral("avcodec_alloc_context3 (audio) failed"));
        return result;
    }
    audioCtx->sample_rate = spec.sampleRate;
    audioCtx->time_base = AVRational{1, spec.sampleRate};
    av_channel_layout_default(&audioCtx->ch_layout, 2);
    audioCtx->sample_fmt = chooseSupportedSampleFormat(audioCtx.get(), audioEnc);
    audioCtx->bit_rate = 128000;
    if (hasFlag(fmt->oformat->flags, AVFMT_GLOBALHEADER)) {
        setFlag(audioCtx->flags, AV_CODEC_FLAG_GLOBAL_HEADER);
    }

    rc = avcodec_open2(audioCtx.get(), audioEnc, nullptr);
    if (rc < 0) {
        result.insert(QStringLiteral("error"), QStringLiteral("avcodec_open2 (audio): %1").arg(avErrorString(rc)));
        return result;
    }
    result.insert(QStringLiteral("opened"), true);

    AVStream* videoStream = avformat_new_stream(fmt.get(), nullptr);
    AVStream* audioStream = avformat_new_stream(fmt.get(), nullptr);
    if (videoStream == nullptr || audioStream == nullptr) {
        result.insert(QStringLiteral("error"), QStringLiteral("avformat_new_stream failed"));
        return result;
    }
    videoStream->time_base = videoCtx->time_base;
    videoStream->avg_frame_rate = videoCtx->framerate;
    videoStream->r_frame_rate = videoCtx->framerate;
    audioStream->time_base = audioCtx->time_base;
    rc = avcodec_parameters_from_context(videoStream->codecpar, videoCtx.get());
    if (rc < 0) {
        result.insert(QStringLiteral("error"), QStringLiteral("avcodec_parameters_from_context (video): %1").arg(avErrorString(rc)));
        return result;
    }
    rc = avcodec_parameters_from_context(audioStream->codecpar, audioCtx.get());
    if (rc < 0) {
        result.insert(QStringLiteral("error"), QStringLiteral("avcodec_parameters_from_context (audio): %1").arg(avErrorString(rc)));
        return result;
    }
    if (spec.withAlpha && spec.container == QStringLiteral("webm")) {
        rc = av_dict_set(&videoStream->metadata, "alpha_mode", "1", 0);
        if (rc < 0) {
            result.insert(QStringLiteral("error"), QStringLiteral("av_dict_set(alpha_mode): %1").arg(avErrorString(rc)));
            return result;
        }
    }

    if (spec.container == QStringLiteral("mp4")) {
        rc = av_opt_set(fmt->priv_data, "movflags", "+faststart", 0);
        if (rc < 0) {
            result.insert(QStringLiteral("error"), QStringLiteral("av_opt_set(movflags): %1").arg(avErrorString(rc)));
            return result;
        }
    }

    if (isCancelRequested(cancelFlag)) {
        result.insert(QStringLiteral("error"), QStringLiteral("cancelled"));
        return result;
    }

    rc = avio_open2(&fmt->pb, tmpPathFfmpeg.constData(), AVIO_FLAG_WRITE, &fmt->interrupt_callback, nullptr);
    if (rc < 0) {
        result.insert(QStringLiteral("error"), QStringLiteral("avio_open2: %1").arg(avErrorString(rc)));
        return result;
    }

    rc = avformat_write_header(fmt.get(), nullptr);
    if (rc < 0) {
        result.insert(QStringLiteral("error"), QStringLiteral("avformat_write_header: %1").arg(avErrorString(rc)));
        return result;
    }

    PacketPtr pkt(av_packet_alloc());
    if (!pkt) {
        result.insert(QStringLiteral("error"), QStringLiteral("av_packet_alloc failed"));
        return result;
    }

    FramePtr videoFrame(av_frame_alloc());
    if (!videoFrame) {
        result.insert(QStringLiteral("error"), QStringLiteral("av_frame_alloc (video) failed"));
        return result;
    }
    videoFrame->format = videoCtx->pix_fmt;
    videoFrame->width = videoCtx->width;
    videoFrame->height = videoCtx->height;
    videoFrame->color_primaries = AVCOL_PRI_BT709;
    videoFrame->color_trc = AVCOL_TRC_BT709;
    videoFrame->colorspace = AVCOL_SPC_BT709;
    videoFrame->color_range = AVCOL_RANGE_MPEG;
    rc = av_frame_get_buffer(videoFrame.get(), 0);
    if (rc < 0) {
        result.insert(QStringLiteral("error"), QStringLiteral("av_frame_get_buffer (video): %1").arg(avErrorString(rc)));
        return result;
    }

    const int64_t audioSamples =
        (static_cast<int64_t>(spec.sampleRate) * static_cast<int64_t>(spec.frameCount)) / static_cast<int64_t>(spec.fps);

    AudioTrackFeeder audioFeeder(audioCtx.get(), fmt.get(), audioStream, pkt.get(), audioSamples, cancelFlag);
    if (!audioFeeder.init(err)) {
        result.insert(QStringLiteral("error"), err);
        return result;
    }

    int videoPackets = 0;
    int audioPackets = 0;
    int64_t nextVideoPts = 0;
    bool videoFlushed = false;

    while (!videoFlushed || !audioFeeder.finished()) {
        if (isCancelRequested(cancelFlag)) {
            result.insert(QStringLiteral("error"), QStringLiteral("cancelled"));
            return result;
        }

        const bool encodeVideo = !videoFlushed &&
            (audioFeeder.finished() ||
             av_compare_ts(nextVideoPts, videoCtx->time_base, audioFeeder.nextPts(), audioCtx->time_base) <= 0);

        if (encodeVideo) {
            if (nextVideoPts < spec.frameCount) {
                rc = av_frame_make_writable(videoFrame.get());
                if (rc < 0) {
                    result.insert(QStringLiteral("error"),
                                  QStringLiteral("av_frame_make_writable (video): %1").arg(avErrorString(rc)));
                    return result;
                }
                videoFrame->pts = nextVideoPts;
                videoFrame->duration = 1;
                fillSyntheticVideoFrame(videoFrame.get(), static_cast<int>(nextVideoPts));
                rc = avcodec_send_frame(videoCtx.get(), videoFrame.get());
                if (rc < 0) {
                    result.insert(QStringLiteral("error"), QStringLiteral("avcodec_send_frame (video): %1").arg(avErrorString(rc)));
                    return result;
                }
                if (!drainEncoder(videoCtx.get(), fmt.get(), videoStream, pkt.get(), videoPackets, cancelFlag, err)) {
                    result.insert(QStringLiteral("error"), err);
                    return result;
                }
                ++nextVideoPts;
            } else {
                rc = avcodec_send_frame(videoCtx.get(), nullptr);
                if (rc < 0 && rc != AVERROR_EOF) {
                    result.insert(QStringLiteral("error"),
                                  QStringLiteral("avcodec_send_frame (video flush): %1").arg(avErrorString(rc)));
                    return result;
                }
                if (!drainEncoder(videoCtx.get(), fmt.get(), videoStream, pkt.get(), videoPackets, cancelFlag, err)) {
                    result.insert(QStringLiteral("error"), err);
                    return result;
                }
                videoFlushed = true;
            }
        } else {
            if (!audioFeeder.step(audioPackets, err)) {
                result.insert(QStringLiteral("error"), err);
                return result;
            }
        }
    }

    if (isCancelRequested(cancelFlag)) {
        result.insert(QStringLiteral("error"), QStringLiteral("cancelled"));
        return result;
    }

    rc = av_write_trailer(fmt.get());
    if (rc < 0) {
        result.insert(QStringLiteral("error"), QStringLiteral("av_write_trailer: %1").arg(avErrorString(rc)));
        return result;
    }
    avio_flush(fmt->pb);
    rc = avio_closep(&fmt->pb);
    if (rc < 0) {
        result.insert(QStringLiteral("error"), QStringLiteral("avio_closep: %1").arg(avErrorString(rc)));
        return result;
    }

    if (!atomicOut.syncAndCommit(err)) {
        result.insert(QStringLiteral("error"), err);
        return result;
    }

    const qint64 bytes = QFileInfo(outPath).size();
    result.insert(QStringLiteral("videoPackets"), videoPackets);
    result.insert(QStringLiteral("audioPackets"), audioPackets);
    result.insert(QStringLiteral("outputBytes"), bytes);
    result.insert(QStringLiteral("available"), videoPackets > 0 && audioPackets > 0 && bytes > 0);
    if (keepOutput) {
        result.insert(QStringLiteral("outputPath"), outPath);
    }
    return result;
}

QJsonObject runAudioMuxProbe(const AudioProbeSpec& spec,
                             const QString& outDir,
                             bool keepOutput,
                             std::atomic<bool>* cancelFlag)
{
    QJsonObject result{
        {QStringLiteral("id"), spec.id},
        {QStringLiteral("container"), spec.container},
        {QStringLiteral("audioCodec"), spec.audioCodecName},
        {QStringLiteral("available"), false},
        {QStringLiteral("registered"), false},
        {QStringLiteral("opened"), false},
        {QStringLiteral("audioPackets"), 0},
        {QStringLiteral("outputBytes"), 0},
    };

    if (isCancelRequested(cancelFlag)) {
        result.insert(QStringLiteral("error"), QStringLiteral("cancelled"));
        return result;
    }

    const AVCodec* audioEnc = avcodec_find_encoder_by_name(spec.audioCodecName.toUtf8().constData());
    if (audioEnc == nullptr) {
        result.insert(QStringLiteral("error"), QStringLiteral("audio_encoder_not_registered"));
        return result;
    }
    result.insert(QStringLiteral("registered"), true);

    const QString outPath = QDir(outDir).filePath(spec.id + QStringLiteral(".") + spec.extension);
    // Declared before FormatPtr so FFmpeg closes the file handle before ~AtomicOutputFile unlinks .tmp (Rule 1).
    AtomicOutputFile atomicOut(outPath, cancelFlag);
    QString err;
    if (!atomicOut.prepare(err)) {
        result.insert(QStringLiteral("error"), err);
        return result;
    }
    const QByteArray tmpPathFfmpeg = encodePathForFfmpeg(atomicOut.tempPath());

    AVFormatContext* rawFmt = nullptr;
    int rc = avformat_alloc_output_context2(
        &rawFmt, nullptr, spec.container.toUtf8().constData(), tmpPathFfmpeg.constData());
    FormatPtr fmt(rawFmt);
    if (rc < 0 || !fmt) {
        result.insert(QStringLiteral("error"), QStringLiteral("avformat_alloc_output_context2: %1").arg(avErrorString(rc)));
        return result;
    }
    fmt->interrupt_callback = AVIOInterruptCB{&ffmpegInterruptCallback, cancelFlag};

    CodecPtr audioCtx(avcodec_alloc_context3(audioEnc));
    if (!audioCtx) {
        result.insert(QStringLiteral("error"), QStringLiteral("avcodec_alloc_context3 failed"));
        return result;
    }
    audioCtx->sample_rate = spec.sampleRate;
    audioCtx->time_base = AVRational{1, spec.sampleRate};
    av_channel_layout_default(&audioCtx->ch_layout, 2);
    audioCtx->sample_fmt = chooseSupportedSampleFormat(audioCtx.get(), audioEnc);
    if (audioEnc->id == AV_CODEC_ID_MP3) {
        audioCtx->bit_rate = 192000;
    }
    if (hasFlag(fmt->oformat->flags, AVFMT_GLOBALHEADER)) {
        setFlag(audioCtx->flags, AV_CODEC_FLAG_GLOBAL_HEADER);
    }

    rc = avcodec_open2(audioCtx.get(), audioEnc, nullptr);
    if (rc < 0) {
        result.insert(QStringLiteral("error"), QStringLiteral("avcodec_open2: %1").arg(avErrorString(rc)));
        return result;
    }
    result.insert(QStringLiteral("opened"), true);

    AVStream* audioStream = avformat_new_stream(fmt.get(), nullptr);
    if (audioStream == nullptr) {
        result.insert(QStringLiteral("error"), QStringLiteral("avformat_new_stream failed"));
        return result;
    }
    audioStream->time_base = audioCtx->time_base;
    rc = avcodec_parameters_from_context(audioStream->codecpar, audioCtx.get());
    if (rc < 0) {
        result.insert(QStringLiteral("error"), QStringLiteral("avcodec_parameters_from_context: %1").arg(avErrorString(rc)));
        return result;
    }

    if (isCancelRequested(cancelFlag)) {
        result.insert(QStringLiteral("error"), QStringLiteral("cancelled"));
        return result;
    }

    rc = avio_open2(&fmt->pb, tmpPathFfmpeg.constData(), AVIO_FLAG_WRITE, &fmt->interrupt_callback, nullptr);
    if (rc < 0) {
        result.insert(QStringLiteral("error"), QStringLiteral("avio_open2: %1").arg(avErrorString(rc)));
        return result;
    }

    rc = avformat_write_header(fmt.get(), nullptr);
    if (rc < 0) {
        result.insert(QStringLiteral("error"), QStringLiteral("avformat_write_header: %1").arg(avErrorString(rc)));
        return result;
    }

    PacketPtr pkt(av_packet_alloc());
    if (!pkt) {
        result.insert(QStringLiteral("error"), QStringLiteral("av_packet_alloc failed"));
        return result;
    }

    AudioTrackFeeder audioFeeder(audioCtx.get(), fmt.get(), audioStream, pkt.get(), spec.totalSamples, cancelFlag);
    if (!audioFeeder.init(err)) {
        result.insert(QStringLiteral("error"), err);
        return result;
    }

    int audioPackets = 0;
    while (!audioFeeder.finished()) {
        if (isCancelRequested(cancelFlag)) {
            result.insert(QStringLiteral("error"), QStringLiteral("cancelled"));
            return result;
        }
        if (!audioFeeder.step(audioPackets, err)) {
            result.insert(QStringLiteral("error"), err);
            return result;
        }
    }

    if (isCancelRequested(cancelFlag)) {
        result.insert(QStringLiteral("error"), QStringLiteral("cancelled"));
        return result;
    }

    rc = av_write_trailer(fmt.get());
    if (rc < 0) {
        result.insert(QStringLiteral("error"), QStringLiteral("av_write_trailer: %1").arg(avErrorString(rc)));
        return result;
    }
    avio_flush(fmt->pb);
    rc = avio_closep(&fmt->pb);
    if (rc < 0) {
        result.insert(QStringLiteral("error"), QStringLiteral("avio_closep: %1").arg(avErrorString(rc)));
        return result;
    }

    if (!atomicOut.syncAndCommit(err)) {
        result.insert(QStringLiteral("error"), err);
        return result;
    }

    const qint64 bytes = QFileInfo(outPath).size();
    result.insert(QStringLiteral("audioPackets"), audioPackets);
    result.insert(QStringLiteral("outputBytes"), bytes);
    result.insert(QStringLiteral("available"), audioPackets > 0 && bytes > 0);
    if (keepOutput) {
        result.insert(QStringLiteral("outputPath"), outPath);
    }
    return result;
}

QJsonObject runPngQImageProbe(const QString& outDir,
                              bool keepOutput,
                              const std::atomic<bool>* cancelFlag)
{
    QJsonObject result{
        {QStringLiteral("id"), QStringLiteral("png_qimage")},
        {QStringLiteral("container"), QStringLiteral("png")},
        {QStringLiteral("available"), false},
        {QStringLiteral("outputBytes"), 0},
        {QStringLiteral("alphaPreserved"), false},
    };

    if (isCancelRequested(cancelFlag)) {
        result.insert(QStringLiteral("error"), QStringLiteral("cancelled"));
        return result;
    }

    QImage img(64, 64, QImage::Format_RGBA8888);
    img.fill(Qt::transparent);
    for (int y = 0; y < 64; ++y) {
        for (int x = 0; x < 64; ++x) {
            if (x < 16) {
                img.setPixelColor(x, y, QColor(0, 0, 0, 0));
            } else if (x < 48) {
                img.setPixelColor(x, y, QColor(40 + x * 3, 90 + y * 2, 180, 128));
            } else {
                img.setPixelColor(x, y, QColor(200, 120, 60, 255));
            }
        }
    }

    QByteArray encoded;
    QBuffer writeBuf(&encoded);
    if (!writeBuf.open(QIODevice::WriteOnly)) {
        result.insert(QStringLiteral("error"), QStringLiteral("png_write_buffer_open_failed"));
        return result;
    }
    const bool saved = img.save(&writeBuf, "PNG");
    writeBuf.close();

    QImage decoded;
    if (saved && !encoded.isEmpty()) {
        QBuffer readBuf(&encoded);
        if (readBuf.open(QIODevice::ReadOnly)) {
            QImageReader reader(&readBuf, "PNG");
            decoded = reader.read().convertToFormat(QImage::Format_RGBA8888);
        }
    }

    const bool alphaOk = !decoded.isNull() && decoded.size() == QSize(64, 64) &&
        decoded.pixelColor(4, 4).alpha() == 0 &&
        decoded.pixelColor(32, 32).alpha() == 128 &&
        decoded.pixelColor(56, 32).alpha() == 255;

    result.insert(QStringLiteral("outputBytes"), static_cast<qint64>(encoded.size()));
    result.insert(QStringLiteral("alphaPreserved"), alphaOk);
    result.insert(QStringLiteral("sha256"), sha256Hex(encoded));

    bool available = saved && alphaOk && !encoded.isEmpty();
    if (!available) {
        result.insert(QStringLiteral("error"), QStringLiteral("png_roundtrip_failed"));
        return result;
    }

    const QString outPath = QDir(outDir).filePath(QStringLiteral("png_qimage.png"));
    AtomicOutputFile atomicOut(outPath, cancelFlag);
    QString commitErr;
    if (!atomicOut.prepare(commitErr)) {
        result.insert(QStringLiteral("error"), commitErr);
        return result;
    }
    {
        QFile f(atomicOut.tempPath());
        if (!f.open(QIODevice::WriteOnly | QIODevice::Truncate)) {
            result.insert(QStringLiteral("error"),
                          QStringLiteral("QFile::open(%1): %2").arg(atomicOut.tempPath(), f.errorString()));
            return result;
        }
        const qint64 written = f.write(encoded);
        if (written != encoded.size() || !f.flush()) {
            result.insert(QStringLiteral("error"),
                          QStringLiteral("QFile::write(%1): %2").arg(atomicOut.tempPath(), f.errorString()));
            return result;
        }
        f.close();
    }

    if (!atomicOut.syncAndCommit(commitErr)) {
        result.insert(QStringLiteral("error"), commitErr);
        return result;
    }

    result.insert(QStringLiteral("available"), true);
    if (keepOutput) {
        result.insert(QStringLiteral("outputPath"), outPath);
    }
    return result;
}

int runCapabilitiesCommand(int& argc,
                           char** argv,
                           const QString& keepOutputsDir,
                           std::atomic<bool>* cancelFlag)
{
    QCoreApplication app(argc, argv);
    av_log_set_level(AV_LOG_QUIET);

    if (isCancelRequested(cancelFlag)) {
        return kExitCancelled;
    }

    std::optional<QTemporaryDir> tempDir;
    QString outDir = keepOutputsDir;
    const bool keepOutputs = !keepOutputsDir.isEmpty();
    if (!keepOutputs) {
        tempDir.emplace();
        if (!tempDir->isValid()) {
            std::fprintf(stderr, "Failed to create temporary directory for encoder probes\n");
            return kExitRuntimeError;
        }
        if (isCancelRequested(cancelFlag)) {
            return kExitCancelled;
        }
        outDir = tempDir->path();
    } else {
        QString dirErr;
        if (!verifyWritableDirectory(outDir, dirErr)) {
            std::fprintf(stderr, "%s\n", dirErr.toUtf8().constData());
            return kExitRuntimeError;
        }
    }

    const QString cfg = QString::fromUtf8(avcodec_configuration());
    const QString license = QString::fromUtf8(avcodec_license());
    QJsonArray disallowedFound;
    for (const char* name : {"libopenh264", "libx264", "libx265"}) {
        if (avcodec_find_encoder_by_name(name) != nullptr) {
            disallowedFound.append(QString::fromLatin1(name));
        }
    }
    const bool hasEnableGpl = cfg.contains(QLatin1String("--enable-gpl"));
    const bool hasEnableNonfree = cfg.contains(QLatin1String("--enable-nonfree"));
    const bool hasEnableOpenh264 = cfg.contains(QLatin1String("--enable-libopenh264"));
    const bool d2Compliant = !hasEnableGpl && !hasEnableNonfree && !hasEnableOpenh264 && disallowedFound.isEmpty();

    QJsonObject probes;
    auto runVideoProbe = [&](const VideoProbeSpec& spec) -> bool {
        if (isCancelRequested(cancelFlag)) {
            return false;
        }
        probes.insert(spec.id, runVideoMuxProbe(spec, outDir, keepOutputs, cancelFlag));
        return !isCancelRequested(cancelFlag);
    };
    auto runAudioProbe = [&](const AudioProbeSpec& spec) -> bool {
        if (isCancelRequested(cancelFlag)) {
            return false;
        }
        probes.insert(spec.id, runAudioMuxProbe(spec, outDir, keepOutputs, cancelFlag));
        return !isCancelRequested(cancelFlag);
    };

    if (!runVideoProbe(VideoProbeSpec{
            .id = QStringLiteral("h264_videotoolbox_mp4"),
            .container = QStringLiteral("mp4"),
            .extension = QStringLiteral("mp4"),
            .videoCodecName = QStringLiteral("h264_videotoolbox"),
            .pixelFormat = AV_PIX_FMT_YUV420P,
            .withAlpha = false,
            .audioCodecName = QStringLiteral("aac"),
            .videoOptions = {{"allow_sw", "1"}},
        })) {
        return kExitCancelled;
    }

    if (!runVideoProbe(VideoProbeSpec{
            .id = QStringLiteral("h264_mf_mp4"),
            .container = QStringLiteral("mp4"),
            .extension = QStringLiteral("mp4"),
            .videoCodecName = QStringLiteral("h264_mf"),
            .pixelFormat = AV_PIX_FMT_NV12,
            .withAlpha = false,
            .audioCodecName = QStringLiteral("aac"),
        })) {
        return kExitCancelled;
    }

    if (!runVideoProbe(VideoProbeSpec{
            .id = QStringLiteral("webm_vp9_opus"),
            .container = QStringLiteral("webm"),
            .extension = QStringLiteral("webm"),
            .videoCodecName = QStringLiteral("libvpx-vp9"),
            .pixelFormat = AV_PIX_FMT_YUV420P,
            .withAlpha = false,
            .audioCodecName = QStringLiteral("libopus"),
            .videoOptions = {{"row-mt", "1"}, {"cpu-used", "6"}},
        })) {
        return kExitCancelled;
    }

    if (!runVideoProbe(VideoProbeSpec{
            .id = QStringLiteral("webm_vp9_alpha_opus"),
            .container = QStringLiteral("webm"),
            .extension = QStringLiteral("webm"),
            .videoCodecName = QStringLiteral("libvpx-vp9"),
            .pixelFormat = AV_PIX_FMT_YUVA420P,
            .withAlpha = true,
            .audioCodecName = QStringLiteral("libopus"),
            .videoOptions = {{"row-mt", "1"}, {"cpu-used", "6"}, {"auto-alt-ref", "0"}},
        })) {
        return kExitCancelled;
    }

    if (!runVideoProbe(VideoProbeSpec{
            .id = QStringLiteral("prores_ks_alpha_mov"),
            .container = QStringLiteral("mov"),
            .extension = QStringLiteral("mov"),
            .videoCodecName = QStringLiteral("prores_ks"),
            .pixelFormat = AV_PIX_FMT_YUVA444P10LE,
            .withAlpha = true,
            .audioCodecName = QStringLiteral("pcm_s16le"),
            .frameCount = 4,
            .videoOptions = {{"profile", "4"}, {"alpha_bits", "16"}},
        })) {
        return kExitCancelled;
    }

    if (!runAudioProbe(AudioProbeSpec{
            .id = QStringLiteral("mp3_libmp3lame"),
            .container = QStringLiteral("mp3"),
            .extension = QStringLiteral("mp3"),
            .audioCodecName = QStringLiteral("libmp3lame"),
        })) {
        return kExitCancelled;
    }

    if (!runAudioProbe(AudioProbeSpec{
            .id = QStringLiteral("wav_pcm_s16le"),
            .container = QStringLiteral("wav"),
            .extension = QStringLiteral("wav"),
            .audioCodecName = QStringLiteral("pcm_s16le"),
        })) {
        return kExitCancelled;
    }

    if (isCancelRequested(cancelFlag)) {
        return kExitCancelled;
    }
    probes.insert(QStringLiteral("png_qimage"), runPngQImageProbe(outDir, keepOutputs, cancelFlag));
    if (isCancelRequested(cancelFlag)) {
        return kExitCancelled;
    }

    // All cross-platform D2 codecs + QImage PNG must pass on every host, and
    // any registered OS H.264 encoder must succeed at open+encode+mux.
    bool probesOk = true;
    const std::array<QLatin1String, 6> requiredProbes{
        QLatin1String("webm_vp9_opus"),
        QLatin1String("webm_vp9_alpha_opus"),
        QLatin1String("prores_ks_alpha_mov"),
        QLatin1String("mp3_libmp3lame"),
        QLatin1String("wav_pcm_s16le"),
        QLatin1String("png_qimage"),
    };
    for (const QLatin1String id : requiredProbes) {
        if (!probes.value(id).toObject().value(QStringLiteral("available")).toBool()) {
            probesOk = false;
        }
    }
    const std::array<QLatin1String, 2> platformProbes{
        QLatin1String("h264_videotoolbox_mp4"),
        QLatin1String("h264_mf_mp4"),
    };
    for (const QLatin1String id : platformProbes) {
        const QJsonObject p = probes.value(id).toObject();
        if (p.value(QStringLiteral("registered")).toBool() && !p.value(QStringLiteral("available")).toBool()) {
            probesOk = false;
        }
    }

    const QJsonObject root{
        {QStringLiteral("command"), QStringLiteral("capabilities")},
        {QStringLiteral("probesOk"), probesOk},
        {QStringLiteral("qtVersion"), QString::fromLatin1(qVersion())},
        {QStringLiteral("ffmpeg"),
         QJsonObject{
             {QStringLiteral("avcodecVersion"),
              QStringLiteral("%1.%2.%3")
                  .arg(AV_VERSION_MAJOR(avcodec_version()))
                  .arg(AV_VERSION_MINOR(avcodec_version()))
                  .arg(AV_VERSION_MICRO(avcodec_version()))},
             {QStringLiteral("avformatVersion"),
              QStringLiteral("%1.%2.%3")
                  .arg(AV_VERSION_MAJOR(avformat_version()))
                  .arg(AV_VERSION_MINOR(avformat_version()))
                  .arg(AV_VERSION_MICRO(avformat_version()))},
             {QStringLiteral("license"), license},
             {QStringLiteral("configuration"), cfg},
         }},
        {QStringLiteral("d2Compliance"),
         QJsonObject{
             {QStringLiteral("compliant"), d2Compliant},
             {QStringLiteral("hasEnableGpl"), hasEnableGpl},
             {QStringLiteral("hasEnableNonfree"), hasEnableNonfree},
             {QStringLiteral("hasEnableLibopenh264"), hasEnableOpenh264},
             {QStringLiteral("disallowedEncodersRegistered"), disallowedFound},
         }},
        {QStringLiteral("probes"), probes},
    };

    const QByteArray json = QJsonDocument(root).toJson(QJsonDocument::Indented);
    std::fwrite(json.constData(), 1, static_cast<std::size_t>(json.size()), stdout);
    if (!probesOk) {
        return kExitRuntimeError;
    }
    return d2Compliant ? kExitOk : kExitUsageOrPolicyError;
}

// ---------------------------------------------------------------------------
// Direct QRhi offscreen render + baked .qsb shader + font + image format probe
// ---------------------------------------------------------------------------

// Thread affinity: main thread only (GPU uniform buffer payload).
struct ProbeUniforms {
    std::array<float, 16> mvp{};
    std::array<float, 4> params{};
};
static_assert(sizeof(ProbeUniforms) == 80);

// Thread affinity: main thread only (GPU vertex buffer payload).
struct QuadVertex {
    float x = 0.0f;
    float y = 0.0f;
    float u = 0.0f;
    float v = 0.0f;
};
static_assert(sizeof(QuadVertex) == 16);

QShader loadBakedShader(const QString& resourcePath)
{
    QFile file(resourcePath);
    if (!file.open(QIODevice::ReadOnly)) {
        return {};
    }
    return QShader::fromSerialized(file.readAll());
}

// Thread affinity: main thread only (owns QRhi and optional Linux QVulkanInstance).
struct PlatformRhiHandle {
#if defined(Q_OS_LINUX) && QT_CONFIG(vulkan)
    QVulkanInstance vulkanInstance;
#endif
    std::unique_ptr<QRhi> rhi;
    bool usedSoftwareRenderer = false;
    QString error;

    bool create()
    {
#if defined(Q_OS_MACOS)
        QRhiMetalInitParams params;
        rhi.reset(QRhi::create(QRhi::Metal, &params));
        if (!rhi) {
            error = QStringLiteral("QRhi::create(Metal) returned null");
            return false;
        }
        return true;
#elif defined(Q_OS_WIN)
        QRhiD3D11InitParams params;
        const bool preferSw = qEnvironmentVariableIntValue("QSG_RHI_PREFER_SOFTWARE_RENDERER") != 0;
        if (!preferSw) {
            rhi.reset(QRhi::create(QRhi::D3D11, &params));
        }
        if (!rhi) {
            rhi.reset(QRhi::create(QRhi::D3D11, &params, QRhi::PreferSoftwareRenderer));
            usedSoftwareRenderer = (rhi != nullptr);
        }
        if (!rhi) {
            error = QStringLiteral("QRhi::create(D3D11/WARP) returned null");
            return false;
        }
        return true;
#elif defined(Q_OS_LINUX) && QT_CONFIG(vulkan)
        vulkanInstance.setApiVersion(QVersionNumber(1, 1));
        vulkanInstance.setExtensions(QRhiVulkanInitParams::preferredInstanceExtensions());
        if (!vulkanInstance.create()) {
            error = QStringLiteral("QVulkanInstance::create failed (errorCode=%1)").arg(vulkanInstance.errorCode());
            return false;
        }
        QRhiVulkanInitParams params;
        params.inst = &vulkanInstance;
        rhi.reset(QRhi::create(QRhi::Vulkan, &params));
        if (!rhi) {
            error = QStringLiteral("QRhi::create(Vulkan) returned null");
            return false;
        }
        return true;
#else
        error = QStringLiteral("Unsupported platform for hardware/software QRhi probe");
        return false;
#endif
    }
};

// Thread affinity: main thread only. Guarantees QRhi::finish() drains any
// queued offscreen readback callback before stack-allocated QRhiReadbackResult
// and its captured locals unwind (TR-LOCK-4, native/AGENTS.md Rule 13).
class ScopedRhiFinish final {
public:
    explicit ScopedRhiFinish(QRhi* rhi) noexcept : m_rhi(rhi) {}
    ~ScopedRhiFinish()
    {
        if (m_rhi != nullptr) {
            m_rhi->finish();
            m_rhi = nullptr;
        }
    }

    ScopedRhiFinish(const ScopedRhiFinish&) = delete;
    ScopedRhiFinish& operator=(const ScopedRhiFinish&) = delete;
    ScopedRhiFinish(ScopedRhiFinish&&) = delete;
    ScopedRhiFinish& operator=(ScopedRhiFinish&&) = delete;

    void finishNow()
    {
        if (m_rhi != nullptr) {
            m_rhi->finish();
            m_rhi = nullptr;
        }
    }

private:
    QRhi* m_rhi = nullptr;
};

QJsonObject renderOffscreenTarget(QRhi* rhi,
                                  const QShader& vertShader,
                                  const QShader& fragShader,
                                  QRhiTexture::Format format,
                                  const QString& formatLabel,
                                  float hdrBoost)
{
    constexpr int kSize = 64;
    const QSize pixelSize(kSize, kSize);
    const bool formatSupported = rhi->isTextureFormatSupported(format);

    QJsonObject report{
        {QStringLiteral("format"), formatLabel},
        {QStringLiteral("width"), kSize},
        {QStringLiteral("height"), kSize},
        {QStringLiteral("supported"), formatSupported},
        {QStringLiteral("ok"), false},
    };
    if (!formatSupported) {
        report.insert(QStringLiteral("error"), QStringLiteral("texture_format_unsupported"));
        return report;
    }

    std::unique_ptr<QRhiTexture> colorTex(
        rhi->newTexture(format, pixelSize, 1, QRhiTexture::RenderTarget | QRhiTexture::UsedAsTransferSource));
    if (!colorTex || !colorTex->create()) {
        report.insert(QStringLiteral("error"), QStringLiteral("create_texture_failed"));
        return report;
    }

    // Declare rpDesc before rt so rt (which stores a non-owning pointer to rpDesc)
    // is destroyed before rpDesc on scope exit (TR-LOCK-4, native/AGENTS.md Rule 1).
    std::unique_ptr<QRhiRenderPassDescriptor> rpDesc;
    std::unique_ptr<QRhiTextureRenderTarget> rt(rhi->newTextureRenderTarget({colorTex.get()}));
    if (!rt) {
        report.insert(QStringLiteral("error"), QStringLiteral("alloc_render_target_failed"));
        return report;
    }
    rpDesc.reset(rt->newCompatibleRenderPassDescriptor());
    if (!rpDesc) {
        report.insert(QStringLiteral("error"), QStringLiteral("create_render_pass_descriptor_failed"));
        return report;
    }
    rt->setRenderPassDescriptor(rpDesc.get());
    if (!rt->create()) {
        report.insert(QStringLiteral("error"), QStringLiteral("create_render_target_failed"));
        return report;
    }

    const std::array<QuadVertex, 4> vertices{{
        {-1.0f, -1.0f, 0.0f, 0.0f},
        { 1.0f, -1.0f, 1.0f, 0.0f},
        {-1.0f,  1.0f, 0.0f, 1.0f},
        { 1.0f,  1.0f, 1.0f, 1.0f},
    }};
    std::unique_ptr<QRhiBuffer> vbuf(
        rhi->newBuffer(QRhiBuffer::Immutable, QRhiBuffer::VertexBuffer, static_cast<quint32>(sizeof(vertices))));
    if (!vbuf || !vbuf->create()) {
        report.insert(QStringLiteral("error"), QStringLiteral("create_vbuf_failed"));
        return report;
    }

    ProbeUniforms uniforms;
    const QMatrix4x4 corr = rhi->clipSpaceCorrMatrix();
    std::memcpy(uniforms.mvp.data(), corr.constData(), sizeof(uniforms.mvp));
    uniforms.params = {1.0f, hdrBoost, 0.0f, 0.0f};

    std::unique_ptr<QRhiBuffer> ubuf(
        rhi->newBuffer(QRhiBuffer::Dynamic, QRhiBuffer::UniformBuffer, static_cast<quint32>(sizeof(uniforms))));
    if (!ubuf || !ubuf->create()) {
        report.insert(QStringLiteral("error"), QStringLiteral("create_ubuf_failed"));
        return report;
    }

    std::unique_ptr<QRhiShaderResourceBindings> srb(rhi->newShaderResourceBindings());
    if (!srb) {
        report.insert(QStringLiteral("error"), QStringLiteral("alloc_srb_failed"));
        return report;
    }
    srb->setBindings({
        QRhiShaderResourceBinding::uniformBuffer(
            0, QRhiShaderResourceBinding::VertexStage | QRhiShaderResourceBinding::FragmentStage, ubuf.get()),
    });
    if (!srb->create()) {
        report.insert(QStringLiteral("error"), QStringLiteral("create_srb_failed"));
        return report;
    }

    std::unique_ptr<QRhiGraphicsPipeline> pipeline(rhi->newGraphicsPipeline());
    if (!pipeline) {
        report.insert(QStringLiteral("error"), QStringLiteral("alloc_pipeline_failed"));
        return report;
    }
    pipeline->setTopology(QRhiGraphicsPipeline::TriangleStrip);
    pipeline->setShaderStages({
        {QRhiShaderStage::Vertex, vertShader},
        {QRhiShaderStage::Fragment, fragShader},
    });
    QRhiVertexInputLayout inputLayout;
    inputLayout.setBindings({{sizeof(QuadVertex)}});
    inputLayout.setAttributes({
        {0, 0, QRhiVertexInputAttribute::Float2, 0},
        {0, 1, QRhiVertexInputAttribute::Float2, 2 * sizeof(float)},
    });
    pipeline->setVertexInputLayout(inputLayout);
    pipeline->setShaderResourceBindings(srb.get());
    pipeline->setRenderPassDescriptor(rpDesc.get());

    QRhiGraphicsPipeline::TargetBlend blend;
    blend.enable = true;
    blend.srcColor = QRhiGraphicsPipeline::One;
    blend.dstColor = QRhiGraphicsPipeline::OneMinusSrcAlpha;
    blend.srcAlpha = QRhiGraphicsPipeline::One;
    blend.dstAlpha = QRhiGraphicsPipeline::OneMinusSrcAlpha;
    pipeline->setTargetBlends({blend});

    if (!pipeline->create()) {
        report.insert(QStringLiteral("error"), QStringLiteral("create_pipeline_failed"));
        return report;
    }

    QRhiCommandBuffer* cb = nullptr;
    if (rhi->beginOffscreenFrame(&cb) != QRhi::FrameOpSuccess || cb == nullptr) {
        report.insert(QStringLiteral("error"), QStringLiteral("begin_offscreen_frame_failed"));
        return report;
    }

    QRhiResourceUpdateBatch* uploads = rhi->nextResourceUpdateBatch();
    uploads->uploadStaticBuffer(vbuf.get(), vertices.data());
    uploads->updateDynamicBuffer(ubuf.get(), 0, static_cast<quint32>(sizeof(uniforms)), &uniforms);

    cb->beginPass(rt.get(), QColor(0, 0, 0, 0), {1.0f, 0}, uploads);
    cb->setGraphicsPipeline(pipeline.get());
    cb->setViewport(QRhiViewport(0.0f, 0.0f, static_cast<float>(kSize), static_cast<float>(kSize)));
    cb->setShaderResources(srb.get());
    const QRhiCommandBuffer::VertexInput vInput(vbuf.get(), 0);
    cb->setVertexInput(0, 1, &vInput);
    cb->draw(4);
    cb->endPass();

    bool readbackDone = false;
    QRhiReadbackResult readback;
    // Destroyed before readback and readbackDone so queued readback callbacks
    // always complete even on endOffscreenFrame() error paths (TR-LOCK-4).
    ScopedRhiFinish finishGuard(rhi);
    readback.completed = [&readbackDone] { readbackDone = true; };
    QRhiResourceUpdateBatch* readBatch = rhi->nextResourceUpdateBatch();
    readBatch->readBackTexture(QRhiReadbackDescription(colorTex.get()), &readback);
    cb->resourceUpdate(readBatch);

    if (rhi->endOffscreenFrame() != QRhi::FrameOpSuccess) {
        finishGuard.finishNow();
        report.insert(QStringLiteral("error"), QStringLiteral("end_offscreen_frame_failed"));
        return report;
    }
    finishGuard.finishNow();

    const int expectedBytes = kSize * kSize * (format == QRhiTexture::RGBA16F ? 8 : 4);
    if (!readbackDone || readback.data.size() != expectedBytes) {
        report.insert(QStringLiteral("error"),
                      QStringLiteral("readback_mismatch: done=%1 bytes=%2 expected=%3")
                          .arg(readbackDone)
                          .arg(readback.data.size())
                          .arg(expectedBytes));
        return report;
    }

    const int totalPixels = kSize * kSize;
    int transparentPixels = 0;
    int semiTransparentPixels = 0;
    int opaquePixels = 0;
    int nonFiniteValues = 0;
    double alphaSum = 0.0;
    float minAlpha = 2.0f;
    float maxAlpha = -1.0f;
    float maxRgb = 0.0f;

    const char* raw = readback.data.constData();
    for (int i = 0; i < totalPixels; ++i) {
        float rgba[4]{};
        if (format == QRhiTexture::RGBA16F) {
            qfloat16 half[4];
            std::memcpy(half, raw + static_cast<std::size_t>(i) * 8u, 8u);
            for (int c = 0; c < 4; ++c) {
                rgba[c] = static_cast<float>(half[c]);
                if (!std::isfinite(rgba[c])) {
                    ++nonFiniteValues;
                }
            }
        } else {
            for (int c = 0; c < 4; ++c) {
                rgba[c] = static_cast<float>(static_cast<unsigned char>(raw[i * 4 + c])) / 255.0f;
            }
        }
        const float a = rgba[3];
        minAlpha = std::min(minAlpha, a);
        maxAlpha = std::max(maxAlpha, a);
        alphaSum += static_cast<double>(a);
        maxRgb = std::max(maxRgb, std::max({rgba[0], rgba[1], rgba[2]}));
        if (a <= 0.0005f) {
            ++transparentPixels;
        } else if (a >= 0.9995f) {
            ++opaquePixels;
        } else {
            ++semiTransparentPixels;
        }
    }

    const int nonOpaquePixels = transparentPixels + semiTransparentPixels;
    const bool alphaVerified = (transparentPixels > 0) && (semiTransparentPixels > 0) &&
        (opaquePixels > 0) && (nonOpaquePixels > 0) && (nonFiniteValues == 0);
    const bool hdrVerified = (format != QRhiTexture::RGBA16F) || (maxRgb > 1.05f);

    report.insert(QStringLiteral("ok"), alphaVerified && hdrVerified);
    report.insert(QStringLiteral("readbackBytes"), readback.data.size());
    report.insert(QStringLiteral("sha256"), sha256Hex(readback.data));
    report.insert(QStringLiteral("minAlpha"), static_cast<double>(minAlpha));
    report.insert(QStringLiteral("maxAlpha"), static_cast<double>(maxAlpha));
    report.insert(QStringLiteral("meanAlpha"), alphaSum / static_cast<double>(totalPixels));
    report.insert(QStringLiteral("maxRgb"), static_cast<double>(maxRgb));
    report.insert(QStringLiteral("transparentPixels"), transparentPixels);
    report.insert(QStringLiteral("semiTransparentPixels"), semiTransparentPixels);
    report.insert(QStringLiteral("opaquePixels"), opaquePixels);
    report.insert(QStringLiteral("nonOpaquePixels"), nonOpaquePixels);
    report.insert(QStringLiteral("nonFiniteValues"), nonFiniteValues);
    report.insert(QStringLiteral("alphaVerified"), alphaVerified);
    if (format == QRhiTexture::RGBA16F) {
        report.insert(QStringLiteral("hdrAboveOneVerified"), hdrVerified);
    }
    return report;
}

QJsonObject runBundledFontProbe(const QString& requestedFontsDir)
{
    QString fontsDir = requestedFontsDir;
    if (fontsDir.isEmpty()) {
        fontsDir = qEnvironmentVariable("NODETOOL_TIMELINE_FONTS_DIR");
    }

    QJsonObject report{
        {QStringLiteral("fontsDir"), fontsDir},
        {QStringLiteral("ok"), false},
    };
    if (fontsDir.isEmpty() || !QDir(fontsDir).exists()) {
        report.insert(QStringLiteral("error"), QStringLiteral("fonts_dir_missing"));
        return report;
    }

    // CoreText on macOS requires an absolute file path for addApplicationFont.
    const QString absFontsDir = QFileInfo(fontsDir).absoluteFilePath();
    report.insert(QStringLiteral("fontsDir"), absFontsDir);

    const QDir dir(absFontsDir);
    const QStringList ttfFiles = dir.entryList({QStringLiteral("*.ttf"), QStringLiteral("*.otf")},
                                               QDir::Files,
                                               QDir::Name);
    QJsonArray loadedFiles;
    QJsonArray loadedFamilies;
    QString primaryFamily;
    QString primaryFile;

    for (const QString& fileName : ttfFiles) {
        const QString fullPath = dir.absoluteFilePath(fileName);
        const int fontId = QFontDatabase::addApplicationFont(fullPath);
        if (fontId >= 0) {
            loadedFiles.append(fileName);
            const QStringList families = QFontDatabase::applicationFontFamilies(fontId);
            for (const QString& fam : families) {
                if (!loadedFamilies.contains(fam)) {
                    loadedFamilies.append(fam);
                }
            }
            if (primaryFamily.isEmpty() && !families.isEmpty() && fileName.startsWith(QLatin1String("Inter"))) {
                primaryFamily = families.first();
                primaryFile = fileName;
            }
        }
    }
    if (primaryFamily.isEmpty() && !loadedFamilies.isEmpty()) {
        primaryFamily = loadedFamilies.first().toString();
        primaryFile = loadedFiles.first().toString();
    }

    report.insert(QStringLiteral("loadedFontFileCount"), loadedFiles.size());
    report.insert(QStringLiteral("loadedFontFiles"), loadedFiles);
    report.insert(QStringLiteral("loadedFamilies"), loadedFamilies);
    report.insert(QStringLiteral("primaryFile"), primaryFile);
    report.insert(QStringLiteral("primaryFamily"), primaryFamily);

    if (primaryFamily.isEmpty()) {
        report.insert(QStringLiteral("error"), QStringLiteral("no_application_fonts_loaded"));
        return report;
    }

    QImage canvas(256, 64, QImage::Format_RGBA8888_Premultiplied);
    canvas.fill(Qt::transparent);
    {
        QPainter painter(&canvas);
        painter.setRenderHint(QPainter::Antialiasing, true);
        painter.setRenderHint(QPainter::TextAntialiasing, true);
        QFont font(primaryFamily);
        font.setPixelSize(34);
        font.setWeight(QFont::DemiBold);
        painter.setFont(font);
        painter.setPen(QColor(255, 255, 255, 230));
        painter.drawText(canvas.rect(), Qt::AlignCenter, QStringLiteral("NodeTool A1"));
    }

    int inkedPixels = 0;
    int antiAliasedPixels = 0;
    int transparentPixels = 0;
    for (int y = 0; y < canvas.height(); ++y) {
        const auto* row = canvas.constScanLine(y);
        for (int x = 0; x < canvas.width(); ++x) {
            const uint8_t a = row[x * 4 + 3];
            if (a == 0) {
                ++transparentPixels;
            } else {
                ++inkedPixels;
                if (a < 230) {
                    ++antiAliasedPixels;
                }
            }
        }
    }

    const QByteArray rawBytes(reinterpret_cast<const char*>(canvas.constBits()),
                              static_cast<qsizetype>(canvas.sizeInBytes()));
    report.insert(QStringLiteral("inkedPixels"), inkedPixels);
    report.insert(QStringLiteral("antiAliasedPixels"), antiAliasedPixels);
    report.insert(QStringLiteral("transparentPixels"), transparentPixels);
    report.insert(QStringLiteral("sha256"), sha256Hex(rawBytes));
    report.insert(QStringLiteral("ok"), inkedPixels > 100 && transparentPixels > 0);
    return report;
}

QJsonObject testImageFormatRoundtrip(const QByteArray& formatName)
{
    QImage src(16, 16, QImage::Format_RGBA8888);
    for (int y = 0; y < 16; ++y) {
        for (int x = 0; x < 16; ++x) {
            src.setPixelColor(x, y, QColor(x * 16, y * 16, 128, formatName == "jpeg" ? 255 : (x < 8 ? 64 : 255)));
        }
    }
    QByteArray data;
    QBuffer writeBuf(&data);
    bool written = false;
    QString writeErr;
    if (writeBuf.open(QIODevice::WriteOnly)) {
        QImageWriter writer(&writeBuf, formatName);
        written = writer.write(src);
        if (!written) {
            writeErr = writer.errorString();
        }
        writeBuf.close();
    } else {
        writeErr = writeBuf.errorString();
    }

    bool readOk = false;
    QString readErr;
    if (written && !data.isEmpty()) {
        QBuffer readBuf(&data);
        if (readBuf.open(QIODevice::ReadOnly)) {
            QImageReader reader(&readBuf, formatName);
            const QImage decoded = reader.read();
            readOk = !decoded.isNull() && decoded.size() == QSize(16, 16);
            if (!readOk) {
                readErr = reader.errorString();
            }
        } else {
            readErr = readBuf.errorString();
        }
    } else {
        readErr = QStringLiteral("skipped_due_to_write_failure");
    }

    QJsonObject obj{
        {QStringLiteral("written"), written},
        {QStringLiteral("read"), readOk},
        {QStringLiteral("bytes"), static_cast<qint64>(data.size())},
    };
    if (!written) {
        obj.insert(QStringLiteral("writeError"), writeErr);
    }
    if (!readOk) {
        obj.insert(QStringLiteral("readError"), readErr);
    }
    return obj;
}

int runProbeRhiCommand(int& argc,
                       char** argv,
                       const QString& fontsDir,
                       const std::atomic<bool>* cancelFlag)
{
    QGuiApplication app(argc, argv);

    if (isCancelRequested(cancelFlag)) {
        return kExitCancelled;
    }

    QJsonArray libPaths;
    for (const QString& p : QCoreApplication::libraryPaths()) {
        libPaths.append(p);
    }

    QJsonArray readerFormats;
    bool hasPng = false;
    bool hasJpeg = false;
    bool hasWebp = false;
    for (const QByteArray& fmt : QImageReader::supportedImageFormats()) {
        const QString s = QString::fromLatin1(fmt).toLower();
        readerFormats.append(s);
        if (s == QLatin1String("png")) {
            hasPng = true;
        } else if (s == QLatin1String("jpeg") || s == QLatin1String("jpg")) {
            hasJpeg = true;
        } else if (s == QLatin1String("webp")) {
            hasWebp = true;
        }
    }

    const QJsonObject pngRoundtrip = testImageFormatRoundtrip("png");
    const QJsonObject jpegRoundtrip = testImageFormatRoundtrip("jpeg");
    const QJsonObject webpRoundtrip = testImageFormatRoundtrip("webp");
    const auto roundtripPassed = [](const QJsonObject& obj) {
        return obj.value(QStringLiteral("written")).toBool() && obj.value(QStringLiteral("read")).toBool();
    };
    const bool roundtripsOk =
        roundtripPassed(pngRoundtrip) && roundtripPassed(jpegRoundtrip) && roundtripPassed(webpRoundtrip);

    QJsonObject imageFormatsObj{
        {QStringLiteral("supportedReaderFormats"), readerFormats},
        {QStringLiteral("png"), hasPng},
        {QStringLiteral("jpeg"), hasJpeg},
        {QStringLiteral("webp"), hasWebp},
        {QStringLiteral("roundtrip"),
         QJsonObject{
             {QStringLiteral("png"), pngRoundtrip},
             {QStringLiteral("jpeg"), jpegRoundtrip},
             {QStringLiteral("webp"), webpRoundtrip},
         }},
    };

    if (isCancelRequested(cancelFlag)) {
        return kExitCancelled;
    }

    const QShader vert = loadBakedShader(QStringLiteral(":/probe/alpha_gradient.vert.qsb"));
    const QShader frag = loadBakedShader(QStringLiteral(":/probe/alpha_gradient.frag.qsb"));
    const bool shadersLoaded = vert.isValid() && frag.isValid();

    PlatformRhiHandle platformRhi;
    const bool rhiCreated = shadersLoaded && platformRhi.create();

    QJsonObject rgba8Report;
    QJsonObject rgba16fReport;
    QString rhiBackend;
    QString driverDeviceName;

    if (rhiCreated) {
        rhiBackend = QString::fromLatin1(platformRhi.rhi->backendName());
        driverDeviceName = QString::fromUtf8(platformRhi.rhi->driverInfo().deviceName);
        rgba8Report = renderOffscreenTarget(
            platformRhi.rhi.get(), vert, frag, QRhiTexture::RGBA8, QStringLiteral("RGBA8"), 1.0f);
        if (isCancelRequested(cancelFlag)) {
            return kExitCancelled;
        }
        rgba16fReport = renderOffscreenTarget(
            platformRhi.rhi.get(), vert, frag, QRhiTexture::RGBA16F, QStringLiteral("RGBA16F"), 1.5f);
    }

    if (isCancelRequested(cancelFlag)) {
        return kExitCancelled;
    }

    const QJsonObject fontReport = runBundledFontProbe(fontsDir);

    if (isCancelRequested(cancelFlag)) {
        return kExitCancelled;
    }

    const bool ok = shadersLoaded && rhiCreated &&
        rgba8Report.value(QStringLiteral("ok")).toBool() &&
        rgba16fReport.value(QStringLiteral("ok")).toBool() &&
        fontReport.value(QStringLiteral("ok")).toBool() &&
        hasPng && hasJpeg && hasWebp && roundtripsOk;

    QJsonObject root{
        {QStringLiteral("command"), QStringLiteral("probe-rhi")},
        {QStringLiteral("ok"), ok},
        {QStringLiteral("qtVersion"), QString::fromLatin1(qVersion())},
        {QStringLiteral("platformName"), QGuiApplication::platformName()},
        {QStringLiteral("libraryPaths"), libPaths},
        {QStringLiteral("shadersLoaded"), shadersLoaded},
        {QStringLiteral("rhiCreated"), rhiCreated},
        {QStringLiteral("rhiBackend"), rhiBackend},
        {QStringLiteral("driverDeviceName"), driverDeviceName},
        {QStringLiteral("usedSoftwareRenderer"), platformRhi.usedSoftwareRenderer},
        {QStringLiteral("rgba8"), rgba8Report},
        {QStringLiteral("rgba16f"), rgba16fReport},
        {QStringLiteral("fontRasterization"), fontReport},
        {QStringLiteral("imageFormats"), imageFormatsObj},
    };
    if (!rhiCreated && !platformRhi.error.isEmpty()) {
        root.insert(QStringLiteral("rhiError"), platformRhi.error);
    }

    const QByteArray json = QJsonDocument(root).toJson(QJsonDocument::Indented);
    std::fwrite(json.constData(), 1, static_cast<std::size_t>(json.size()), stdout);
    return ok ? kExitOk : kExitRuntimeError;
}

void printUsage()
{
    std::fprintf(stderr,
                 "Usage: nodetool-timeline-render <subcommand> [options]\n"
                 "\n"
                 "Subcommands:\n"
                 "  capabilities [--json] [--keep-outputs <dir>]\n"
                 "      Run real open+encode+mux probes for D2 LGPL FFmpeg codecs and QImage PNG.\n"
                 "  probe-rhi [--json] [--fonts-dir <dir>] [-platform <name>]\n"
                 "      Run displayless offscreen direct-QRhi RGBA8/RGBA16F alpha shader, bundled font,\n"
                 "      and QImageReader format probes (use QT_QPA_PLATFORM=offscreen or -platform offscreen).\n");
}

// ---------------------------------------------------------------------------
// Strict CLI argument parser (TR-LOCK-2)
// ---------------------------------------------------------------------------

enum class Subcommand {
    None,
    Help,
    Capabilities,
    ProbeRhi,
};

// Thread affinity: main thread only (parsed CLI arguments value).
struct ParsedCliArgs {
    Subcommand subcommand = Subcommand::None;
    QString fontsDir;
    QString keepOutputsDir;
    std::vector<char*> qtArgv;
    QString error;
};

bool isQtValueOption(const QString& arg)
{
    return arg == QLatin1String("-platform") ||
        arg == QLatin1String("-platformpluginpath") ||
        arg == QLatin1String("-platformtheme") ||
        arg == QLatin1String("-plugin");
}

bool consumeOptionValue(int argc,
                        char** argv,
                        int& index,
                        const QString& optName,
                        QString& valueOut,
                        QString& errorOut)
{
    if (index + 1 >= argc) {
        errorOut = QStringLiteral("Option %1 requires a value").arg(optName);
        return false;
    }
    const QString next = QString::fromLocal8Bit(argv[index + 1]);
    if (next.isEmpty() || next.startsWith(QLatin1Char('-'))) {
        errorOut = QStringLiteral("Option %1 requires a value (got '%2')").arg(optName, next);
        return false;
    }
    ++index;
    valueOut = next;
    return true;
}

ParsedCliArgs parseCliArgs(int argc, char** argv)
{
    ParsedCliArgs parsed;
    if (argc > 0) {
        parsed.qtArgv.push_back(argv[0]);
    }
    if (argc < 2) {
        parsed.error = QStringLiteral("Missing subcommand");
        return parsed;
    }

    // First locate and validate the subcommand (permitting leading Qt platform
    // flags such as `-platform offscreen` before the subcommand).
    int subcommandIndex = -1;
    for (int i = 1; i < argc; ++i) {
        const QString arg = QString::fromLocal8Bit(argv[i]);
        if (arg == QLatin1String("--help") || arg == QLatin1String("-h")) {
            parsed.subcommand = Subcommand::Help;
            return parsed;
        }
        if (isQtValueOption(arg)) {
            QString val;
            if (!consumeOptionValue(argc, argv, i, arg, val, parsed.error)) {
                return parsed;
            }
            parsed.qtArgv.push_back(argv[i - 1]);
            parsed.qtArgv.push_back(argv[i]);
            continue;
        }
        subcommandIndex = i;
        break;
    }

    if (subcommandIndex < 0) {
        parsed.error = QStringLiteral("Missing subcommand");
        return parsed;
    }

    const QString subcmdToken = QString::fromLocal8Bit(argv[subcommandIndex]);
    if (subcmdToken == QLatin1String("capabilities")) {
        parsed.subcommand = Subcommand::Capabilities;
    } else if (subcmdToken == QLatin1String("probe-rhi")) {
        parsed.subcommand = Subcommand::ProbeRhi;
    } else {
        parsed.error = QStringLiteral("Unknown subcommand: %1").arg(subcmdToken);
        return parsed;
    }

    // Now strictly parse options valid for the validated subcommand.
    for (int i = subcommandIndex + 1; i < argc; ++i) {
        const QString arg = QString::fromLocal8Bit(argv[i]);
        if (arg == QLatin1String("--help") || arg == QLatin1String("-h")) {
            parsed.subcommand = Subcommand::Help;
            return parsed;
        }
        if (arg == QLatin1String("--json")) {
            continue;
        }
        if (isQtValueOption(arg)) {
            QString val;
            if (!consumeOptionValue(argc, argv, i, arg, val, parsed.error)) {
                return parsed;
            }
            parsed.qtArgv.push_back(argv[i - 1]);
            parsed.qtArgv.push_back(argv[i]);
            continue;
        }
        if (parsed.subcommand == Subcommand::Capabilities) {
            if (arg == QLatin1String("--keep-outputs")) {
                if (!consumeOptionValue(argc, argv, i, arg, parsed.keepOutputsDir, parsed.error)) {
                    return parsed;
                }
                continue;
            }
            if (arg.startsWith(QLatin1String("--keep-outputs="))) {
                const QString val = arg.mid(static_cast<qsizetype>(std::strlen("--keep-outputs=")));
                if (val.isEmpty()) {
                    parsed.error = QStringLiteral("Option --keep-outputs requires a non-empty directory");
                    return parsed;
                }
                parsed.keepOutputsDir = val;
                continue;
            }
        }
        if (parsed.subcommand == Subcommand::ProbeRhi) {
            if (arg == QLatin1String("--fonts-dir")) {
                if (!consumeOptionValue(argc, argv, i, arg, parsed.fontsDir, parsed.error)) {
                    return parsed;
                }
                continue;
            }
            if (arg.startsWith(QLatin1String("--fonts-dir="))) {
                const QString val = arg.mid(static_cast<qsizetype>(std::strlen("--fonts-dir=")));
                if (val.isEmpty()) {
                    parsed.error = QStringLiteral("Option --fonts-dir requires a non-empty directory");
                    return parsed;
                }
                parsed.fontsDir = val;
                continue;
            }
        }
        parsed.error = QStringLiteral("Unknown argument: %1").arg(arg);
        return parsed;
    }

    return parsed;
}

}  // namespace

int main(int argc, char** argv)
{
    try {
        ParsedCliArgs parsed = parseCliArgs(argc, argv);
        if (!parsed.error.isEmpty()) {
            std::fprintf(stderr, "%s\n", parsed.error.toUtf8().constData());
            printUsage();
            return kExitUsageOrPolicyError;
        }
        if (parsed.subcommand == Subcommand::Help) {
            printUsage();
            return kExitOk;
        }

        ScopedSignalWatcher signalWatcher;
        if (!signalWatcher.ok()) {
            std::fprintf(stderr, "Signal watcher initialization failed: %s\n", signalWatcher.initError().c_str());
            return kExitRuntimeError;
        }
        int qtArgc = static_cast<int>(parsed.qtArgv.size());
        parsed.qtArgv.push_back(nullptr);

        int rc = kExitUsageOrPolicyError;
        if (parsed.subcommand == Subcommand::Capabilities) {
            rc = runCapabilitiesCommand(qtArgc, parsed.qtArgv.data(), parsed.keepOutputsDir, signalWatcher.cancelFlag());
        } else if (parsed.subcommand == Subcommand::ProbeRhi) {
            rc = runProbeRhiCommand(qtArgc, parsed.qtArgv.data(), parsed.fontsDir, signalWatcher.cancelFlag());
        } else {
            printUsage();
            return kExitUsageOrPolicyError;
        }

        if (signalWatcher.watcherFailed() && signalWatcher.receivedSignal() == 0) {
            std::fprintf(stderr,
                         "Signal watcher failed during execution (errno=%d); aborted cleanly\n",
                         signalWatcher.watcherError());
            return kExitRuntimeError;
        }
        return rc;
    } catch (const std::exception& ex) {
        std::fprintf(stderr, "Unhandled exception: %s\n", ex.what());
        return kExitRuntimeError;
    } catch (...) {
        std::fprintf(stderr, "Unhandled unknown exception\n");
        return kExitRuntimeError;
    }
}
