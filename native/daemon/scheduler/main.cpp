#include "scheduler_service.h"

#include "nodetool/daemon/client.h"
#include "nodetool/daemon/transport.h"
#include "nodetool/daemon/wire/paths.h"

#include <nlohmann/json.hpp>

#include <algorithm>
#include <array>
#include <atomic>
#include <charconv>
#include <chrono>
#include <condition_variable>
#include <csignal>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <deque>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <mutex>
#include <optional>
#include <string>
#include <string_view>
#include <thread>
#include <unordered_map>
#include <vector>

#if !defined(_WIN32)
#include <cerrno>
#include <fcntl.h>
#include <poll.h>
#include <sys/file.h>
#include <sys/stat.h>
#include <unistd.h>
#else
#ifndef NOMINMAX
#define NOMINMAX
#endif
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <io.h>
#include <windows.h>
#include <shellapi.h>
#endif

// `nodetool-scheduler` executable (docs/plans/native-apps/daemon-generic-store.md section 4, T7).
// Supervises trigger schedules, file watches, and job dispatch over nodetool::daemon::Client.
// Speaks line-delimited JSON control frames over stdin/stdout with nodetool-daemon.
namespace {

namespace fs = std::filesystem;
namespace sched = nodetool::daemon::scheduler;
namespace wire = nodetool::daemon::wire;
namespace transport = nodetool::daemon::transport;
using Json = nlohmann::json;

// Parsed CLI arguments (main thread only, immutable after argument parsing).
struct Args {
    fs::path database;
    fs::path graphRunner;
    std::string pythonWorkerUrl;
    std::string pythonWorkerToken;
    std::string pythonWorkerCmd;
    std::string userId = "1";
    std::chrono::milliseconds sweepInterval{5000};
    std::chrono::milliseconds idleExitGrace{300};
    bool backgroundSweeps = true;
};

int usage() {
    std::cerr << "usage: nodetool-scheduler --database <path> [--user <id>] [--sweep-ms <ms>] "
                 "[--graph-runner <path>] [--python-worker-url <url>] [--python-worker-token <token>] "
                 "[--python-worker-cmd <cmd>] [--idle-exit-ms <ms>] [--no-background-sweeps]\n";
    return 2;
}

std::optional<std::uint64_t> parseNumber(const std::string& text) {
    std::uint64_t value = 0;
    const auto [end, ec] = std::from_chars(text.data(), text.data() + text.size(), value);
    if (ec != std::errc() || end != text.data() + text.size()) return std::nullopt;
    return value;
}

// Single-instance advisory lock per data folder (<dataDir>/scheduler.lock).
// Guarantees two active schedulers can never run simultaneously against one data folder.
// Thread affinity: main thread only.
class SchedulerLock {
public:
    SchedulerLock() = default;
    SchedulerLock(const SchedulerLock&) = delete;
    SchedulerLock& operator=(const SchedulerLock&) = delete;
    ~SchedulerLock() { release(); }

    bool acquire(const fs::path& lockPath) {
        std::error_code ec;
        if (!lockPath.parent_path().empty()) {
            fs::create_directories(lockPath.parent_path(), ec);
        }
#if !defined(_WIN32)
        // SCH-LOCK-8: verify fstat(fd) matches stat(lockPath) (st_dev + st_ino) in a retry loop
        // so an unlinked/replaced lock inode is never accepted as the active lock.
        for (int tries = 0; tries < 8; ++tries) {
            const int fd = ::open(lockPath.c_str(), O_RDWR | O_CREAT | O_CLOEXEC, 0600);
            if (fd < 0) return false;
            if (::flock(fd, LOCK_EX | LOCK_NB) != 0) {
                ::close(fd);
                return false;
            }
            struct stat fdSt{};
            struct stat pathSt{};
            if (::fstat(fd, &fdSt) != 0 || ::stat(lockPath.c_str(), &pathSt) != 0 ||
                fdSt.st_dev != pathSt.st_dev || fdSt.st_ino != pathSt.st_ino) {
                (void)::flock(fd, LOCK_UN);
                ::close(fd);
                continue;
            }
            (void)::lseek(fd, 0, SEEK_SET);
            (void)::ftruncate(fd, 0);
            const std::string pidStr = std::to_string(static_cast<long long>(::getpid())) + "\n";
            (void)::write(fd, pidStr.data(), pidStr.size());
            m_fd = fd;
            return true;
        }
        return false;
#else
        const HANDLE h = CreateFileW(lockPath.c_str(), GENERIC_READ | GENERIC_WRITE,
                                     FILE_SHARE_READ | FILE_SHARE_WRITE, nullptr, OPEN_ALWAYS,
                                     FILE_ATTRIBUTE_NORMAL, nullptr);
        if (h == INVALID_HANDLE_VALUE) return false;
        OVERLAPPED ov{};
        if (LockFileEx(h, LOCKFILE_EXCLUSIVE_LOCK | LOCKFILE_FAIL_IMMEDIATELY, 0, MAXDWORD, MAXDWORD, &ov) == 0) {
            CloseHandle(h);
            return false;
        }
        m_handle = h;
        return true;
#endif
    }

    static bool holderIsAlive(const fs::path& lockPath) noexcept {
#if !defined(_WIN32)
        std::ifstream in(lockPath);
        long long pid = 0;
        if (!(in >> pid) || pid <= 0 || pid == static_cast<long long>(::getpid())) {
            return false;
        }
        if (::kill(static_cast<pid_t>(pid), 0) == 0) return true;
        return errno == EPERM;
#else
        (void)lockPath;
        return false;
#endif
    }

    void release() noexcept {
#if !defined(_WIN32)
        if (m_fd >= 0) {
            (void)::flock(m_fd, LOCK_UN);
            ::close(m_fd);
            m_fd = -1;
        }
#else
        if (m_handle != INVALID_HANDLE_VALUE) {
            OVERLAPPED ov{};
            (void)UnlockFileEx(m_handle, 0, MAXDWORD, MAXDWORD, &ov);
            CloseHandle(m_handle);
            m_handle = INVALID_HANDLE_VALUE;
        }
#endif
    }

private:
#if !defined(_WIN32)
    int m_fd = -1;
#else
    HANDLE m_handle = INVALID_HANDLE_VALUE;
#endif
};

#if !defined(_WIN32)
bool setFdFlagsChecked(int fd, int getCmd, int setCmd, int flag) noexcept {
    if (fd < 0) return false;
    int flags = -1;
    do {
        flags = ::fcntl(fd, getCmd, 0);
    } while (flags < 0 && errno == EINTR);
    if (flags < 0) return false;
    const int desired = static_cast<int>(static_cast<unsigned int>(flags) | static_cast<unsigned int>(flag));
    if (desired != flags) {
        int rc = -1;
        do {
            rc = ::fcntl(fd, setCmd, desired);
        } while (rc < 0 && errno == EINTR);
        if (rc < 0) return false;
    }
    int verified = -1;
    do {
        verified = ::fcntl(fd, getCmd, 0);
    } while (verified < 0 && errno == EINTR);
    return verified >= 0 &&
           (static_cast<unsigned int>(verified) & static_cast<unsigned int>(flag)) == static_cast<unsigned int>(flag);
}

bool setNonBlockingChecked(int fd) noexcept {
    return setFdFlagsChecked(fd, F_GETFL, F_SETFL, O_NONBLOCK);
}

bool setCloexecChecked(int fd) noexcept {
    return setFdFlagsChecked(fd, F_GETFD, F_SETFD, FD_CLOEXEC);
}
#endif

// Scoped POSIX SIGTERM/SIGINT watcher using pthread_sigmask + sigwait + a self-pipe
// (SCH-LOCK-2). Zero global mutable state (native Rule 14). Must be constructed on
// the main thread BEFORE starting any worker threads so all workers inherit the mask.
// Thread-safe: wakeFd() / triggerWake() / signalReceived() may be called from any thread.
class SignalGuard {
public:
    SignalGuard() {
#if !defined(_WIN32)
        sigemptyset(&m_mask);
        sigaddset(&m_mask, SIGTERM);
        sigaddset(&m_mask, SIGINT);
        sigaddset(&m_mask, SIGUSR1);
        (void)::pthread_sigmask(SIG_BLOCK, &m_mask, nullptr);

        if (::pipe(m_wakePipe) == 0) {
            if (!setCloexecChecked(m_wakePipe[0]) || !setCloexecChecked(m_wakePipe[1]) ||
                !setNonBlockingChecked(m_wakePipe[0]) || !setNonBlockingChecked(m_wakePipe[1])) {
                ::close(m_wakePipe[0]);
                ::close(m_wakePipe[1]);
                m_wakePipe[0] = -1;
                m_wakePipe[1] = -1;
            }
        }

        // Shared with the sigwait watcher thread so flags stay alive during teardown (Rule 1).
        auto received = m_received;
        auto stopping = m_stopping;
        const sigset_t mask = m_mask;
        const int writeFd = m_wakePipe[1];
        m_thread = std::thread([mask, writeFd, received, stopping]() {
            for (;;) {
                int sig = 0;
                if (::sigwait(&mask, &sig) != 0) continue;
                if (sig == SIGTERM || sig == SIGINT) {
                    received->store(true, std::memory_order_release);
                    if (writeFd >= 0) {
                        const char b = 'S';
                        (void)::write(writeFd, &b, 1);
                    }
                    break;
                }
                if (sig == SIGUSR1 && stopping->load(std::memory_order_acquire)) {
                    break;
                }
            }
        });
#endif
    }

    SignalGuard(const SignalGuard&) = delete;
    SignalGuard& operator=(const SignalGuard&) = delete;

    ~SignalGuard() {
#if !defined(_WIN32)
        m_stopping->store(true, std::memory_order_release);
        if (m_thread.joinable()) {
            (void)::pthread_kill(m_thread.native_handle(), SIGUSR1);
            m_thread.join();
        }
        if (m_wakePipe[0] >= 0) {
            ::close(m_wakePipe[0]);
            m_wakePipe[0] = -1;
        }
        if (m_wakePipe[1] >= 0) {
            ::close(m_wakePipe[1]);
            m_wakePipe[1] = -1;
        }
#endif
    }

    [[nodiscard]] int wakeFd() const noexcept {
#if !defined(_WIN32)
        return m_wakePipe[0];
#else
        return -1;
#endif
    }

    void triggerWake() const noexcept {
#if !defined(_WIN32)
        const int fd = m_wakePipe[1];
        if (fd >= 0) {
            const char b = 'W';
            (void)::write(fd, &b, 1);
        }
#endif
    }

    [[nodiscard]] bool signalReceived() const noexcept {
        return m_received->load(std::memory_order_acquire);
    }

private:
#if !defined(_WIN32)
    sigset_t m_mask{};
    int m_wakePipe[2]{-1, -1};
    std::thread m_thread;
#endif
    // Shared with the sigwait watcher thread (Rule 1).
    std::shared_ptr<std::atomic<bool>> m_received = std::make_shared<std::atomic<bool>>(false);
    std::shared_ptr<std::atomic<bool>> m_stopping = std::make_shared<std::atomic<bool>>(false);
};

#if !defined(_WIN32)
bool pollHas(short revents, short mask) noexcept {
    return (static_cast<unsigned int>(revents) & static_cast<unsigned int>(mask)) != 0U;
}
#endif

// Bounded, non-blocking, interruptible newline-delimited JSON control writer for stdout.
// Thread-safe: `State::mutex` guards the outbound queue, shutdown flags, and wake pipe;
// a dedicated writer thread (`m_thread`) is the sole writer to stdout so
// `SchedulerService::Impl::workerThread` never blocks on a full stdout pipe (ASTRA-R3-CORE-13).
class ControlWriter {
public:
    static constexpr std::size_t kMaxOutboundBytes = std::size_t{16} * 1024 * 1024;
    static constexpr auto kWriteStallTimeout = std::chrono::seconds(5);

    explicit ControlWriter(std::function<void()> onBroken = {})
        : m_state(std::make_shared<State>(std::move(onBroken))) {
#if !defined(_WIN32)
        // ASTRA-R4-CORE-12: verify nonblocking stdout and wake-pipe setup before starting
        // the writer thread so a failed fcntl/pipe never restores a blocking shutdown hang.
        const bool stdoutOk = setNonBlockingChecked(STDOUT_FILENO);
        bool wakeOk = false;
        if (stdoutOk && ::pipe(m_state->wakePipe) == 0) {
            wakeOk = setCloexecChecked(m_state->wakePipe[0]) && setCloexecChecked(m_state->wakePipe[1]) &&
                     setNonBlockingChecked(m_state->wakePipe[0]) && setNonBlockingChecked(m_state->wakePipe[1]);
            if (!wakeOk) {
                m_state->closeWakeLocked();
            }
        }
        if (!stdoutOk || !wakeOk) {
            m_state->broken.store(true, std::memory_order_release);
            m_state->exited = true;
            m_state->joined = true;
            return;
        }
#endif
        // Shared with the writer thread so `m_thread` never captures raw `this` (Rules 1, 12).
        m_thread = std::thread([state = m_state]() { state->run(); });
    }

    ControlWriter(const ControlWriter&) = delete;
    ControlWriter& operator=(const ControlWriter&) = delete;

    ~ControlWriter() {
        cancel();
    }

    bool send(const Json& msg) {
        if (m_state->broken.load(std::memory_order_acquire)) return false;
        std::string line = msg.dump(-1, ' ', false, Json::error_handler_t::replace);
        line.push_back('\n');
        return sendSerialized(std::move(line));
    }

    bool sendSerialized(std::string line) {
        if (m_state->broken.load(std::memory_order_acquire)) return false;
        if (line.empty() || line.back() != '\n') line.push_back('\n');
        bool notify = false;
        std::function<void()> cb;
        {
            const std::lock_guard lock(m_state->mutex);
            if (m_state->broken.load(std::memory_order_acquire) || m_state->stopping || m_state->cancelNow) {
                return false;
            }
            if (line.size() > kMaxOutboundBytes || m_state->queuedBytes > kMaxOutboundBytes - line.size()) {
                m_state->broken.store(true, std::memory_order_release);
                m_state->cancelNow = true;
                m_state->queue.clear();
                m_state->queuedBytes = 0;
                if (!m_state->brokenNotified) {
                    m_state->brokenNotified = true;
                    notify = true;
                    cb = m_state->onBroken;
                }
                m_state->wakeLocked();
            } else {
                m_state->queuedBytes += line.size();
                m_state->queue.push_back(std::move(line));
                m_state->wakeLocked();
            }
        }
        m_state->cv.notify_one();
        if (notify) {
            if (cb) cb();
            return false;
        }
        return !m_state->broken.load(std::memory_order_acquire);
    }

    // Stops accepting new frames, waits up to `deadline` for queued frames to flush, then
    // interrupts any stalled stdout write and joins `m_thread`. Thread-safe and idempotent.
    void stop(std::chrono::steady_clock::time_point deadline) {
        std::thread toJoin;
        {
            std::unique_lock lock(m_state->mutex);
            m_state->stopping = true;
            if (m_state->stopDeadline == std::chrono::steady_clock::time_point{} || deadline < m_state->stopDeadline) {
                m_state->stopDeadline = deadline;
            }
            if (deadline <= std::chrono::steady_clock::now()) {
                m_state->cancelNow = true;
                m_state->queue.clear();
                m_state->queuedBytes = 0;
            }
            m_state->wakeLocked();
            m_state->cv.notify_all();
            if (m_state->joined) return;
            if (m_state->joining) {
                m_state->exitedCv.wait(lock, [this] { return m_state->joined; });
                return;
            }
            m_state->joining = true;
            toJoin = std::move(m_thread);
        }
        {
            std::unique_lock lock(m_state->mutex);
            if (!m_state->exitedCv.wait_until(lock, deadline, [this] { return m_state->exited; })) {
                m_state->cancelNow = true;
                m_state->queue.clear();
                m_state->queuedBytes = 0;
                m_state->wakeLocked();
                m_state->cv.notify_all();
            }
        }
#if defined(_WIN32)
        if (toJoin.joinable()) {
            const auto winHandle = reinterpret_cast<HANDLE>(toJoin.native_handle());
            std::unique_lock lock(m_state->mutex);
            while (!m_state->exited) {
                lock.unlock();
                (void)CancelSynchronousIo(winHandle);
                lock.lock();
                (void)m_state->exitedCv.wait_for(lock, std::chrono::milliseconds(10), [this] { return m_state->exited; });
            }
        }
#endif
        if (toJoin.joinable()) {
            toJoin.join();
        }
        {
            const std::lock_guard lock(m_state->mutex);
            m_state->closeWakeLocked();
            m_state->onBroken = nullptr;
            m_state->joined = true;
        }
        m_state->exitedCv.notify_all();
    }

    void cancel() {
        stop(std::chrono::steady_clock::time_point::min());
    }

    [[nodiscard]] bool isBroken() const noexcept {
        return m_state->broken.load(std::memory_order_acquire);
    }

private:
    // Shared between ControlWriter and its dedicated stdout writer thread (Rule 1).
    // Thread-safe: `mutex` guards queue, flags, callbacks, and wakePipe lifecycle; `broken` is atomic.
    struct State {
        explicit State(std::function<void()> cb) : onBroken(std::move(cb)) {}

        std::mutex mutex;
        std::condition_variable cv;
        std::condition_variable exitedCv;
        std::deque<std::string> queue;
        std::size_t queuedBytes = 0;
        bool stopping = false;
        bool cancelNow = false;
        bool exited = false;
        bool joining = false;
        bool joined = false;
        bool brokenNotified = false;
        std::chrono::steady_clock::time_point stopDeadline{};
        std::atomic<bool> broken{false};
        std::function<void()> onBroken;
#if !defined(_WIN32)
        int wakePipe[2]{-1, -1};
#endif

        void wakeLocked() noexcept {
#if !defined(_WIN32)
            if (wakePipe[1] >= 0) {
                const char b = 'W';
                (void)::write(wakePipe[1], &b, 1);
            }
#endif
        }

        void closeWakeLocked() noexcept {
#if !defined(_WIN32)
            if (wakePipe[0] >= 0) {
                ::close(wakePipe[0]);
                wakePipe[0] = -1;
            }
            if (wakePipe[1] >= 0) {
                ::close(wakePipe[1]);
                wakePipe[1] = -1;
            }
#endif
        }

        void run() {
            using Clock = std::chrono::steady_clock;
            std::string current;
            std::size_t offset = 0;
            auto lastProgress = Clock::now();
            bool sawBroken = false;

            for (;;) {
                if (offset >= current.size()) {
                    current.clear();
                    offset = 0;
                    std::unique_lock lock(mutex);
                    cv.wait(lock, [this] { return cancelNow || !queue.empty() || stopping; });
                    if (cancelNow) break;
                    if (queue.empty() && stopping) break;
                    current = std::move(queue.front());
                    queue.pop_front();
                    queuedBytes -= current.size();
                    lastProgress = Clock::now();
                }

                bool shouldCancel = false;
                bool isStopping = false;
                Clock::time_point deadline{};
#if !defined(_WIN32)
                int wfd = -1;
#endif
                {
                    const std::lock_guard lock(mutex);
                    shouldCancel = cancelNow;
                    isStopping = stopping;
                    deadline = stopDeadline;
#if !defined(_WIN32)
                    wfd = wakePipe[0];
#endif
                }
                if (shouldCancel) break;

#if !defined(_WIN32)
                const ssize_t n = ::write(STDOUT_FILENO, current.data() + offset, current.size() - offset);
                if (n > 0) {
                    offset += static_cast<std::size_t>(n);
                    lastProgress = Clock::now();
                    continue;
                }
                if (n < 0 && errno == EINTR) continue;
                if (n < 0 && (errno == EAGAIN || errno == EWOULDBLOCK)) {
                    const auto now = Clock::now();
                    if (isStopping && deadline != Clock::time_point{} && now >= deadline) {
                        sawBroken = true;
                        break;
                    }
                    if (now - lastProgress >= kWriteStallTimeout) {
                        sawBroken = true;
                        break;
                    }
                    std::array<pollfd, 2> pfds{};
                    nfds_t nfds = 0;
                    pfds[nfds++] = pollfd{STDOUT_FILENO, POLLOUT, 0};
                    if (wfd >= 0) pfds[nfds++] = pollfd{wfd, POLLIN, 0};
                    int waitMs = 50;
                    if (isStopping && deadline != Clock::time_point{}) {
                        const auto rem = std::chrono::duration_cast<std::chrono::milliseconds>(deadline - now).count();
                        waitMs = static_cast<int>(std::clamp<std::int64_t>(rem, 1, 50));
                    }
                    const int pr = ::poll(pfds.data(), nfds, waitMs);
                    if (pr > 0) {
                        if (wfd >= 0 && nfds > 1 && pollHas(pfds[1].revents, POLLIN)) {
                            std::array<char, 64> drain{};
                            for (;;) {
                                const ssize_t r = ::read(wfd, drain.data(), drain.size());
                                if (r > 0) continue;
                                if (r < 0 && errno == EINTR) continue;
                                break;
                            }
                        }
                        if (pollHas(pfds[0].revents, static_cast<short>(POLLERR | POLLHUP | POLLNVAL))) {
                            sawBroken = true;
                            break;
                        }
                    }
                    continue;
                }
                sawBroken = true;
                break;
#else
                const HANDLE hOut = GetStdHandle(STD_OUTPUT_HANDLE);
                if (hOut == INVALID_HANDLE_VALUE || hOut == nullptr) {
                    sawBroken = true;
                    break;
                }
                const DWORD chunk = static_cast<DWORD>(std::min<std::size_t>(current.size() - offset, 4096));
                DWORD written = 0;
                if (WriteFile(hOut, current.data() + offset, chunk, &written, nullptr) == 0 || written == 0) {
                    sawBroken = true;
                    break;
                }
                offset += static_cast<std::size_t>(written);
                lastProgress = Clock::now();
#endif
            }

            bool notify = false;
            std::function<void()> cb;
            {
                const std::lock_guard lock(mutex);
                if (sawBroken) {
                    broken.store(true, std::memory_order_release);
                    queue.clear();
                    queuedBytes = 0;
                    if (!stopping && !cancelNow && !brokenNotified) {
                        brokenNotified = true;
                        notify = true;
                        cb = onBroken;
                    }
                }
                exited = true;
            }
            exitedCv.notify_all();
            if (notify && cb) cb();
        }
    };

    // Shared with `m_thread` (Rule 1).
    std::shared_ptr<State> m_state;
    // Owned exclusively by ControlWriter (never stored in State) and joined in stop()/dtor.
    std::thread m_thread;
};

// Per-user daemon Client pool.
// Thread-safe: m_mutex guards m_clients map.
class ClientPool {
public:
    ClientPool(nodetool::daemon::ConnectOptions baseOpts, std::string primaryUserId,
               std::shared_ptr<nodetool::daemon::Client> primary)
        : m_baseOpts(std::move(baseOpts)) {
        m_clients.emplace(std::move(primaryUserId), std::move(primary));
    }

    std::shared_ptr<nodetool::daemon::Client> get(const std::string& userId) {
        const std::string effective = userId.empty() ? m_baseOpts.userId : userId;
        {
            const std::lock_guard lock(m_mutex);
            if (const auto it = m_clients.find(effective); it != m_clients.end()) {
                return it->second;
            }
        }
        auto opts = m_baseOpts;
        opts.userId = effective;
        auto res = nodetool::daemon::Client::connect(opts);
        if (!res) {
            std::cerr << "nodetool-scheduler: failed to connect daemon client for user " << effective
                      << ": " << res.error().message << '\n';
            return nullptr;
        }
        std::shared_ptr<nodetool::daemon::Client> opened(std::move(res).value());
        std::shared_ptr<nodetool::daemon::Client> duplicate;
        std::shared_ptr<nodetool::daemon::Client> winner;
        {
            const std::lock_guard lock(m_mutex);
            auto [it, inserted] = m_clients.emplace(effective, opened);
            if (inserted) {
                winner = opened;
            } else {
                winner = it->second;
                duplicate = std::move(opened);
            }
        }
        if (duplicate) {
            (void)duplicate->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2));
        }
        return winner;
    }

    void shutdownAll(std::chrono::steady_clock::time_point deadline) {
        std::vector<std::shared_ptr<nodetool::daemon::Client>> list;
        {
            const std::lock_guard lock(m_mutex);
            list.reserve(m_clients.size());
            for (auto& [uid, client] : m_clients) {
                list.push_back(std::move(client));
            }
            m_clients.clear();
        }
        for (auto& client : list) {
            if (client) (void)client->shutdown(deadline);
        }
    }

private:
    nodetool::daemon::ConnectOptions m_baseOpts;
    std::mutex m_mutex;
    std::unordered_map<std::string, std::shared_ptr<nodetool::daemon::Client>> m_clients;
};

#if defined(_WIN32)
std::string wideToUtf8(const wchar_t* input) {
    if (input == nullptr || input[0] == L'\0') return {};
    const int needed = WideCharToMultiByte(CP_UTF8, 0, input, -1, nullptr, 0, nullptr, nullptr);
    if (needed <= 1) return {};
    std::string out(static_cast<std::size_t>(needed - 1), '\0');
    (void)WideCharToMultiByte(CP_UTF8, 0, input, -1, out.data(), needed, nullptr, nullptr);
    return out;
}
#endif

} // namespace

int main(int argc, char** argv) {
    transport::ignoreBrokenPipeSignal();
    // Install scoped SIGTERM/SIGINT watcher BEFORE starting any worker threads (SCH-LOCK-2).
    // Shared with ControlWriter::onBroken callback so broken stdout wakes poll() immediately.
    auto signals = std::make_shared<SignalGuard>();

    Args args;
#if defined(_WIN32)
    int wargc = 0;
    LPWSTR* wargv = CommandLineToArgvW(GetCommandLineW(), &wargc);
    struct LocalFreeGuard {
        LPWSTR* ptr = nullptr;
        ~LocalFreeGuard() {
            if (ptr != nullptr) LocalFree(ptr);
        }
    } wargvGuard{wargv};
    if (wargv == nullptr || wargc <= 1) return usage();
    for (int i = 1; i < wargc; ++i) {
        const std::string flag = wideToUtf8(wargv[i]);
        if (flag == "--help" || flag == "-h") return usage();
        if (flag == "--no-background-sweeps") {
            args.backgroundSweeps = false;
            continue;
        }
        if (i + 1 >= wargc) {
            std::cerr << "nodetool-scheduler: " << flag << " needs a value\n";
            return 2;
        }
        const wchar_t* rawVal = wargv[++i];
        if (flag == "--database") {
            args.database = fs::path(rawVal);
        } else if (flag == "--graph-runner") {
            args.graphRunner = fs::path(rawVal);
        } else {
            const std::string value = wideToUtf8(rawVal);
            if (flag == "--user") {
                args.userId = value;
            } else if (flag == "--python-worker-url") {
                args.pythonWorkerUrl = value;
            } else if (flag == "--python-worker-token") {
                args.pythonWorkerToken = value;
            } else if (flag == "--python-worker-cmd") {
                args.pythonWorkerCmd = value;
            } else if (flag == "--sweep-ms") {
                const auto n = parseNumber(value);
                if (!n) return usage();
                args.sweepInterval = std::chrono::milliseconds(std::max<std::uint64_t>(*n, 50));
            } else if (flag == "--idle-exit-ms") {
                const auto n = parseNumber(value);
                if (!n) return usage();
                args.idleExitGrace = std::chrono::milliseconds(*n);
            } else {
                std::cerr << "nodetool-scheduler: unknown flag " << flag << '\n';
                return 2;
            }
        }
    }
#else
    if (argc <= 1) return usage();
    for (int i = 1; i < argc; ++i) {
        const std::string flag(argv[i]);
        if (flag == "--help" || flag == "-h") return usage();
        if (flag == "--no-background-sweeps") {
            args.backgroundSweeps = false;
            continue;
        }
        if (i + 1 >= argc) {
            std::cerr << "nodetool-scheduler: " << flag << " needs a value\n";
            return 2;
        }
        const std::string value(argv[++i]);
        if (flag == "--database") {
            args.database = wire::pathFromUtf8(value);
        } else if (flag == "--user") {
            args.userId = value;
        } else if (flag == "--graph-runner") {
            args.graphRunner = wire::pathFromUtf8(value);
        } else if (flag == "--python-worker-url") {
            args.pythonWorkerUrl = value;
        } else if (flag == "--python-worker-token") {
            args.pythonWorkerToken = value;
        } else if (flag == "--python-worker-cmd") {
            args.pythonWorkerCmd = value;
        } else if (flag == "--sweep-ms") {
            const auto n = parseNumber(value);
            if (!n) return usage();
            args.sweepInterval = std::chrono::milliseconds(std::max<std::uint64_t>(*n, 50));
        } else if (flag == "--idle-exit-ms") {
            const auto n = parseNumber(value);
            if (!n) return usage();
            args.idleExitGrace = std::chrono::milliseconds(*n);
        } else {
            std::cerr << "nodetool-scheduler: unknown flag " << flag << '\n';
            return 2;
        }
    }
#endif
    if (args.database.empty()) return usage();

    const fs::path dataDir = args.database.parent_path();
    const fs::path lockPath = dataDir / "scheduler.lock";
    SchedulerLock lock;
    // SCH-PERF-6: bounded exponential backoff with fast-fail when a live competing scheduler
    // holds scheduler.lock (exits losers in ~15-20 ms instead of spinning 1.14 s).
    constexpr std::array<int, 7> kLockRetryMs{5, 10, 15, 25, 40, 50, 50};
    bool locked = lock.acquire(lockPath);
    for (std::size_t i = 0; !locked && i < kLockRetryMs.size(); ++i) {
        if (signals->signalReceived()) return 0;
        if (i >= 2 && SchedulerLock::holderIsAlive(lockPath)) {
            break;
        }
        std::this_thread::sleep_for(std::chrono::milliseconds(kLockRetryMs[i]));
        locked = lock.acquire(lockPath);
    }
    if (!locked) {
        std::cerr << "nodetool-scheduler: another scheduler already holds scheduler.lock for " << dataDir.string() << '\n';
        return 1;
    }

    nodetool::daemon::ConnectOptions connectOpts;
    connectOpts.database = args.database;
    connectOpts.userId = args.userId;
    connectOpts.appName = "nodetool-scheduler";
    // ASTRA-R3-CORE-14: generate one process-wide instanceId shared across primaryClient and
    // every per-user ClientPool connection so peerPid==0 lease fallback recognizes this process.
    connectOpts.instanceId = transport::randomHex32();
    connectOpts.startOnDemand = false;
    connectOpts.startTimeout = std::chrono::milliseconds(10000);

    // Brief retry on Errc::Conflict covers a sub-millisecond socket FIN race during clean handoff,
    // while still rejecting a second live scheduler after scheduler.lock unlink (SCH-LOCK-8).
    auto clientRes = nodetool::daemon::Client::connect(connectOpts);
    for (int attempt = 0; !clientRes && clientRes.error().code == nodetool::Errc::Conflict && attempt < 3; ++attempt) {
        if (signals->signalReceived()) return 0;
        std::this_thread::sleep_for(std::chrono::milliseconds(20));
        clientRes = nodetool::daemon::Client::connect(connectOpts);
    }
    if (!clientRes) {
        std::cerr << "nodetool-scheduler: failed to connect to daemon: " << clientRes.error().message << '\n';
        return 1;
    }
    // Shared with ClientPool and SchedulerService user-client lookup callbacks (Rule 1).
    std::shared_ptr<nodetool::daemon::Client> primaryClient(std::move(clientRes).value());
    auto clientPool = std::make_shared<ClientPool>(connectOpts, args.userId, primaryClient);

    // Shared between main loop and async RPC reply / active-state callbacks (Rule 1).
    auto writer = std::make_shared<ControlWriter>([signals]() { signals->triggerWake(); });
    if (writer->isBroken()) {
        std::cerr << "nodetool-scheduler: failed to configure nonblocking control output\n";
        clientPool->shutdownAll(std::chrono::steady_clock::now() + std::chrono::seconds(2));
        primaryClient.reset();
        lock.release();
        return 1;
    }
#if !defined(_WIN32)
    if (!setNonBlockingChecked(STDIN_FILENO)) {
        std::cerr << "nodetool-scheduler: failed to configure nonblocking control input\n";
        writer->cancel();
        clientPool->shutdownAll(std::chrono::steady_clock::now() + std::chrono::seconds(2));
        primaryClient.reset();
        lock.release();
        return 1;
    }
#endif
    // Shared between main loop and async RPC completion callbacks (Rule 1).
    auto inFlightRpcs = std::make_shared<std::atomic<int>>(0);

    sched::SchedulerService::Options svcOpts;
    svcOpts.client = primaryClient;
    svcOpts.clientForUser = [clientPool](const std::string& uid) { return clientPool->get(uid); };
    svcOpts.dataDir = dataDir;
    svcOpts.graphRunner = args.graphRunner;
    svcOpts.pythonWorkerUrl = args.pythonWorkerUrl;
    svcOpts.pythonWorkerToken = args.pythonWorkerToken;
    svcOpts.pythonWorkerCmd = args.pythonWorkerCmd;
    svcOpts.sweepInterval = args.sweepInterval;
    svcOpts.backgroundSweeps = args.backgroundSweeps;
    svcOpts.ownsExclusiveLock = true;
    svcOpts.onActiveChanged = [writer](bool active) {
        (void)writer->send(Json{{"type", "state"}, {"active", active}});
    };

    auto svcRes = sched::SchedulerService::open(std::move(svcOpts));
    if (!svcRes) {
        std::cerr << "nodetool-scheduler: failed to open service: " << svcRes.error().message << '\n';
        writer->cancel();
        clientPool->shutdownAll(std::chrono::steady_clock::now() + std::chrono::seconds(2));
        return 1;
    }
    auto service = std::move(svcRes).value();

    (void)writer->send(Json{
        {"type", "ready"},
        {"pid", static_cast<std::int64_t>(transport::selfPid())},
        {"active", service->hasActiveWork()},
    });

    using Clock = std::chrono::steady_clock;
    constexpr std::size_t kMaxReadBufBytes = std::size_t{16} * 1024 * 1024;
    std::optional<Clock::time_point> idleSince;
    bool shutdownRequested = signals->signalReceived() || writer->isBroken();
    bool stdinFrameOverflow = false;
    bool idleExitSent = false;
    std::string readBuf;

    auto processLine = [&](std::string_view line) {
        if (line.empty()) return;
        const Json msg = Json::parse(line, nullptr, false);
        if (!msg.is_object()) return;
        const std::string type = msg.value("type", std::string());
        if (type == "shutdown") {
            shutdownRequested = true;
            return;
        }
        if (type == "notify") {
            idleSince.reset();
            service->notify();
            return;
        }
        if (type == "rpc") {
            if (!msg.contains("id") || !msg["id"].is_number_unsigned()) return;
            const std::uint64_t id = msg["id"].get<std::uint64_t>();
            const std::string method = msg.value("method", std::string());
            const std::string userId = msg.value("userId", args.userId);
            const Json params = (msg.contains("params") && msg["params"].is_object()) ? msg["params"] : Json::object();
            idleSince.reset();
            inFlightRpcs->fetch_add(1, std::memory_order_relaxed);
            service->handleRpc(method, userId, params, [writer, inFlightRpcs, id](sched::TriggerRpcOutcome outcome) {
                Json reply{
                    {"type", "reply"},
                    {"id", id},
                    {"active", outcome.active},
                };
                if (outcome.error) {
                    reply["ok"] = false;
                    reply["error"] = wire::toJson(*outcome.error);
                } else {
                    reply["ok"] = true;
                    reply["result"] = std::move(outcome.result);
                }
                // ASTRA-R4-CORE-5: if an individual RPC reply exceeds the 16 MiB control protocol
                // frame limit, return a bounded TooLarge RPC error instead of breaking ControlWriter.
                std::string serialized = reply.dump(-1, ' ', false, Json::error_handler_t::replace);
                serialized.push_back('\n');
                if (serialized.size() > ControlWriter::kMaxOutboundBytes) {
                    Json tooLargeReply{
                        {"type", "reply"},
                        {"id", id},
                        {"active", outcome.active},
                        {"ok", false},
                        {"error", wire::toJson(wire::WireError::make(
                                      wire::ErrorCode::TooLarge,
                                      "trigger RPC response exceeds control protocol limit",
                                      Json{{"limit", ControlWriter::kMaxOutboundBytes}}))},
                    };
                    (void)writer->send(tooLargeReply);
                } else {
                    (void)writer->sendSerialized(std::move(serialized));
                }
                inFlightRpcs->fetch_sub(1, std::memory_order_relaxed);
            });
        }
    };

    // SCH-LOCK-2 / SCH-LOCK-10 / SCH-PERF-6 / ASTRA-R3-CORE-15: scan each incoming chunk for
    // '\n' BEFORE enforcing the per-frame 16 MiB cap so a chunk completing one valid frame and
    // beginning another is never rejected, and previously buffered bytes are never rescanned.
    auto consumeReadBytes = [&](const char* data, std::size_t count) {
        std::size_t pos = 0;
        while (!shutdownRequested && pos < count) {
            const void* found = std::memchr(data + pos, '\n', count - pos);
            if (found == nullptr) {
                const std::size_t rem = count - pos;
                if (readBuf.size() > kMaxReadBufBytes || rem > kMaxReadBufBytes - readBuf.size()) {
                    stdinFrameOverflow = true;
                    shutdownRequested = true;
                    readBuf.clear();
                    return;
                }
                readBuf.append(data + pos, rem);
                return;
            }
            const std::size_t nlIdx = static_cast<std::size_t>(static_cast<const char*>(found) - data);
            const std::size_t segLen = nlIdx - pos;
            if (readBuf.size() > kMaxReadBufBytes || segLen > kMaxReadBufBytes - readBuf.size()) {
                stdinFrameOverflow = true;
                shutdownRequested = true;
                readBuf.clear();
                return;
            }
            std::string_view lineView;
            if (readBuf.empty()) {
                lineView = std::string_view(data + pos, segLen);
            } else {
                readBuf.append(data + pos, segLen);
                lineView = readBuf;
            }
            if (!lineView.empty() && lineView.back() == '\r') {
                lineView.remove_suffix(1);
            }
            pos = nlIdx + 1;
            processLine(lineView);
            readBuf.clear();
            if (readBuf.capacity() > std::size_t{256} * 1024) {
                std::string().swap(readBuf);
            }
        }
    };

    while (!shutdownRequested) {
        if (signals->signalReceived() || writer->isBroken()) {
            shutdownRequested = true;
            break;
        }
#if !defined(_WIN32)
        std::array<pollfd, 2> pfds{};
        nfds_t nfds = 0;
        pfds[nfds++] = pollfd{STDIN_FILENO, POLLIN, 0};
        const int sigWakeFd = signals->wakeFd();
        if (sigWakeFd >= 0) pfds[nfds++] = pollfd{sigWakeFd, POLLIN, 0};
        const int pr = ::poll(pfds.data(), nfds, 50);
        if (pr > 0) {
            if (sigWakeFd >= 0 && nfds > 1 && pollHas(pfds[1].revents, static_cast<short>(POLLIN | POLLHUP | POLLERR))) {
                char drain[64];
                for (;;) {
                    const ssize_t r = ::read(sigWakeFd, drain, sizeof(drain));
                    if (r > 0) continue;
                    if (r < 0 && errno == EINTR) continue;
                    break;
                }
                if (signals->signalReceived() || writer->isBroken()) {
                    shutdownRequested = true;
                    break;
                }
            }
            if (pollHas(pfds[0].revents, POLLIN)) {
                char chunk[4096];
                for (;;) {
                    const ssize_t n = ::read(STDIN_FILENO, chunk, sizeof(chunk));
                    if (n > 0) {
                        consumeReadBytes(chunk, static_cast<std::size_t>(n));
                        if (shutdownRequested) break;
                    } else if (n == 0) {
                        shutdownRequested = true;
                        break;
                    } else {
                        if (errno == EAGAIN || errno == EWOULDBLOCK || errno == EINTR) break;
                        shutdownRequested = true;
                        break;
                    }
                }
            } else if (pollHas(pfds[0].revents, static_cast<short>(POLLHUP | POLLERR | POLLNVAL))) {
                shutdownRequested = true;
            }
        }
#else
        const HANDLE hIn = GetStdHandle(STD_INPUT_HANDLE);
        DWORD avail = 0;
        if (hIn == INVALID_HANDLE_VALUE || hIn == nullptr || PeekNamedPipe(hIn, nullptr, 0, nullptr, &avail, nullptr) == 0) {
            const DWORD err = GetLastError();
            if (err == ERROR_BROKEN_PIPE || err == ERROR_PIPE_NOT_CONNECTED) {
                shutdownRequested = true;
            } else {
                std::this_thread::sleep_for(std::chrono::milliseconds(50));
            }
        } else if (avail > 0) {
            char chunk[4096];
            DWORD readBytes = 0;
            if (ReadFile(hIn, chunk, std::min<DWORD>(avail, sizeof(chunk)), &readBytes, nullptr) == 0 || readBytes == 0) {
                shutdownRequested = true;
            } else {
                consumeReadBytes(chunk, static_cast<std::size_t>(readBytes));
            }
        } else {
            std::this_thread::sleep_for(std::chrono::milliseconds(50));
        }
#endif

        if (shutdownRequested || signals->signalReceived() || writer->isBroken()) break;

        const bool busy = service->hasActiveWork() || inFlightRpcs->load(std::memory_order_relaxed) > 0;
        if (busy) {
            idleSince.reset();
        } else if (args.idleExitGrace.count() > 0) {
            const auto now = Clock::now();
            if (!idleSince) {
                idleSince = now;
            } else if (now - *idleSince >= args.idleExitGrace) {
                (void)writer->send(Json{{"type", "idle_exit"}});
                idleExitSent = true;
                break;
            }
        }
    }

    // ASTRA-R3-CORE-13: flush idle_exit briefly on clean idle exit, or cancel stalled stdout
    // immediately on signal/shutdown so blocked stdout never delays graceful shutdown.
    if (idleExitSent) {
        writer->stop(Clock::now() + std::chrono::milliseconds(500));
    } else {
        writer->cancel();
    }

    const auto shutdownStatus = service->shutdown(Clock::now() + std::chrono::seconds(5));
    if (shutdownStatus != nodetool::ShutdownStatus::Complete) {
        // ASTRA-R3-CORE-5: never shut down ClientPool, drop primaryClient, or release
        // scheduler.lock while a worker or runner thread is still active past the deadline.
        std::fflush(stderr);
        std::_Exit(1);
    }
    service.reset();
    clientPool->shutdownAll(Clock::now() + std::chrono::seconds(2));
    primaryClient.reset();
    lock.release();
    // ASTRA-R4-CORE-5: return non-zero on unexpected control output failure or stdin frame
    // overflow so SchedulerSupervisor preserves restart intent instead of treating exit 0 as clean.
    const bool controlFailed = writer->isBroken() || stdinFrameOverflow;
    return controlFailed ? 1 : 0;
}
