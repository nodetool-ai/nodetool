#include "scheduler_supervisor.h"

#include "nodetool/daemon/wire/messages.h"
#include "nodetool/daemon/wire/paths.h"

#include <algorithm>
#include <array>
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <deque>
#include <mutex>
#include <string_view>
#include <thread>
#include <unordered_map>
#include <utility>
#include <vector>

#if defined(__APPLE__)
#include <crt_externs.h>
#include <mach-o/dyld.h>
#endif

#if !defined(_WIN32)
#include <cerrno>
#include <csignal>
#include <fcntl.h>
#include <poll.h>
#include <sys/wait.h>
#include <unistd.h>
#if !defined(__APPLE__)
extern char** environ;
#endif
#else
#ifndef NOMINMAX
#define NOMINMAX
#endif
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>
#endif

namespace nodetool::daemon::server {

namespace {

namespace fs = std::filesystem;
using Json = nlohmann::json;
using Clock = std::chrono::steady_clock;
using wire::ErrorCode;
using wire::WireError;

#if !defined(_WIN32)
std::vector<std::string> buildChildEnvWithToken(const std::string& pythonWorkerToken) {
    std::vector<std::string> envStrings;
#if defined(__APPLE__)
    char** const rawEnv = *_NSGetEnviron();
#else
    char** const rawEnv = environ;
#endif
    if (rawEnv != nullptr) {
        for (char** p = rawEnv; *p != nullptr; ++p) {
            const std::string_view entry(*p);
            if (entry.starts_with("NODETOOL_PYTHON_WORKER_TOKEN=") ||
                entry.starts_with("NODETOOL_WORKER_TOKEN=")) {
                continue;
            }
            envStrings.emplace_back(entry);
        }
    }
    if (!pythonWorkerToken.empty()) {
        envStrings.push_back("NODETOOL_PYTHON_WORKER_TOKEN=" + pythonWorkerToken);
    }
    return envStrings;
}
#else
std::vector<wchar_t> buildWideChildEnvWithToken(const std::wstring& pythonWorkerToken) {
    std::vector<std::wstring> entries;
    if (LPWCH raw = GetEnvironmentStringsW(); raw != nullptr) {
        for (const wchar_t* p = raw; *p != L'\0';) {
            const std::wstring entry(p);
            p += entry.size() + 1;
            const std::size_t eq = entry.find(L'=');
            if (eq != std::wstring::npos && eq > 0) {
                std::wstring key = entry.substr(0, eq);
                for (wchar_t& ch : key) {
                    if (ch >= L'a' && ch <= L'z') ch = static_cast<wchar_t>(ch - L'a' + L'A');
                }
                if (key == L"NODETOOL_PYTHON_WORKER_TOKEN" || key == L"NODETOOL_WORKER_TOKEN") {
                    continue;
                }
            }
            entries.push_back(entry);
        }
        FreeEnvironmentStringsW(raw);
    }
    if (!pythonWorkerToken.empty()) {
        entries.push_back(L"NODETOOL_PYTHON_WORKER_TOKEN=" + pythonWorkerToken);
    }
    std::vector<wchar_t> block;
    for (const auto& e : entries) {
        block.insert(block.end(), e.begin(), e.end());
        block.push_back(L'\0');
    }
    block.push_back(L'\0');
    return block;
}
#endif

fs::path currentExecutableDir() {
#if defined(__APPLE__)
    std::uint32_t size = 0;
    (void)_NSGetExecutablePath(nullptr, &size);
    if (size > 0) {
        std::string buf(size, '\0');
        if (_NSGetExecutablePath(buf.data(), &size) == 0) {
            std::error_code ec;
            return fs::weakly_canonical(fs::path(buf.c_str()), ec).parent_path();
        }
    }
#elif defined(__linux__)
    std::error_code ec;
    const fs::path exe = fs::read_symlink("/proc/self/exe", ec);
    if (!ec) return exe.parent_path();
#elif defined(_WIN32)
    std::wstring buf(32768, L'\0');
    const DWORD len = GetModuleFileNameW(nullptr, buf.data(), static_cast<DWORD>(buf.size()));
    if (len > 0 && len < buf.size()) {
        buf.resize(len);
        return fs::path(buf).parent_path();
    }
#endif
    return {};
}

bool hasSurroundingAsciiWhitespace(std::string_view value) noexcept {
    if (value.empty()) return false;
    const auto isSpace = [](char c) noexcept {
        return c == ' ' || c == '\t' || c == '\r' || c == '\n' || c == '\v' || c == '\f';
    };
    return isSpace(value.front()) || isSpace(value.back());
}

bool isValidatedAbsolutePathString(std::string_view raw) noexcept {
    if (raw.empty() || hasSurroundingAsciiWhitespace(raw) || raw.find('\0') != std::string_view::npos) {
        return false;
    }
#if defined(_WIN32)
    const auto isAlpha = [](char c) noexcept { return (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z'); };
    if (raw.size() >= 3 && isAlpha(raw[0]) && raw[1] == ':' && (raw[2] == '\\' || raw[2] == '/')) {
        return true;
    }
    if (raw.size() >= 5 && raw[0] == '\\' && raw[1] == '\\') {
        const std::string_view rest = raw.substr(2);
        const std::size_t sep = rest.find_first_of("\\/");
        if (sep == std::string_view::npos || sep == 0) return false;
        const std::string_view share = rest.substr(sep + 1);
        return !share.empty() && share.front() != '\\' && share.front() != '/';
    }
    return false;
#else
    return raw.front() == '/';
#endif
}

bool isValidatedAbsolutePath(const fs::path& path) {
    if (path.empty() || !path.is_absolute()) return false;
    return isValidatedAbsolutePathString(wire::pathUtf8(path));
}

bool isExecutableFile(const fs::path& path) {
    if (path.empty()) return false;
    std::error_code ec;
    if (!fs::is_regular_file(path, ec) || ec) return false;
#if !defined(_WIN32)
    return ::access(path.c_str(), X_OK) == 0;
#else
    return true;
#endif
}

std::string trimAscii(std::string_view input) {
    const std::size_t first = input.find_first_not_of(" \t\r\n");
    if (first == std::string_view::npos) return {};
    const std::size_t last = input.find_last_not_of(" \t\r\n");
    return std::string(input.substr(first, last - first + 1));
}

std::string firstEnvNonEmpty(std::initializer_list<const char*> names) {
    for (const char* name : names) {
        // NOLINTNEXTLINE(concurrency-mt-unsafe): startup-only env read
        if (const char* env = std::getenv(name); env != nullptr && env[0] != '\0') {
            std::string trimmed = trimAscii(env);
            if (!trimmed.empty()) return trimmed;
        }
    }
    return {};
}

bool hasGuestAssetsDir(const fs::path& bundlePath) {
    const std::string stem = wire::pathUtf8(bundlePath.stem());
    if (stem.empty()) return false;
    const fs::path assetsDir = bundlePath.parent_path() / wire::pathFromUtf8(stem + ".assets");
    std::error_code ec;
    return fs::is_directory(assetsDir, ec) && !ec;
}

fs::path canonicalizeIfPossible(const fs::path& path) {
    std::error_code ec;
    const fs::path resolved = fs::weakly_canonical(path, ec);
    return ec ? path : resolved;
}

struct PendingRpc {
    std::uint64_t id = 0;
    std::string method;
    std::string userId;
    Json params = Json::object();
    std::function<void(TriggerRpcOutcome)> done;
    bool sent = false;
};

constexpr std::array<int, 6> kBackoffMs{100, 200, 500, 1000, 2000, 5000};
constexpr std::size_t kMaxStdinBufBytes = std::size_t{16} * 1024 * 1024;
constexpr std::size_t kMaxStdoutBufBytes = std::size_t{16} * 1024 * 1024;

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

#if defined(_WIN32)
std::wstring utf8ToWide(std::string_view input) {
    if (input.empty()) return {};
    const int needed = MultiByteToWideChar(CP_UTF8, 0, input.data(), static_cast<int>(input.size()), nullptr, 0);
    if (needed <= 0) return {};
    std::wstring out(static_cast<std::size_t>(needed), L'\0');
    (void)MultiByteToWideChar(CP_UTF8, 0, input.data(), static_cast<int>(input.size()), out.data(), needed);
    return out;
}

std::wstring quoteWindowsArg(const std::wstring& arg) {
    if (!arg.empty() && arg.find_first_of(L" \t\n\v\"") == std::wstring::npos) {
        return arg;
    }
    std::wstring out;
    out.push_back(L'"');
    std::size_t backslashes = 0;
    for (wchar_t ch : arg) {
        if (ch == L'\\') {
            ++backslashes;
        } else if (ch == L'"') {
            out.append(backslashes * 2 + 1, L'\\');
            out.push_back(L'"');
            backslashes = 0;
        } else {
            if (backslashes > 0) {
                out.append(backslashes, L'\\');
                backslashes = 0;
            }
            out.push_back(ch);
        }
    }
    if (backslashes > 0) out.append(backslashes * 2, L'\\');
    out.push_back(L'"');
    return out;
}

bool createOverlappedPipePair(bool parentWrites, HANDLE& parentHandle, HANDLE& childHandle) {
    static std::atomic<std::uint64_t> seq{1};
    const std::uint64_t id = seq.fetch_add(1, std::memory_order_relaxed);
    const std::wstring name = L"\\\\.\\pipe\\nodetool-sched-" + std::to_wstring(GetCurrentProcessId()) + L"-" +
                              std::to_wstring(id) + (parentWrites ? L"-in" : L"-out");
    const DWORD openMode = (parentWrites ? PIPE_ACCESS_OUTBOUND : PIPE_ACCESS_INBOUND) | FILE_FLAG_OVERLAPPED | FILE_FLAG_FIRST_PIPE_INSTANCE;
    HANDLE serverEnd = CreateNamedPipeW(name.c_str(), openMode, PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT, 1, 65536, 65536, 0, nullptr);
    if (serverEnd == INVALID_HANDLE_VALUE) return false;

    SECURITY_ATTRIBUTES sa{};
    sa.nLength = sizeof(sa);
    sa.bInheritHandle = TRUE;
    const DWORD clientAccess = parentWrites ? GENERIC_READ : GENERIC_WRITE;
    HANDLE clientEnd = CreateFileW(name.c_str(), clientAccess, 0, &sa, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr);
    if (clientEnd == INVALID_HANDLE_VALUE) {
        CloseHandle(serverEnd);
        return false;
    }
    parentHandle = serverEnd;
    childHandle = clientEnd;
    return true;
}
#endif

} // namespace

// Thread-safe: `mutex` guards pending RPCs, request flags, shutdown coordination, and
// wakePipe/wakeEvent lifecycle; process/pipe I/O state is accessed only on `thread`.
struct SchedulerSupervisor::Impl {
    Options options;

    std::mutex mutex;
    std::condition_variable shutdownCv;
    std::uint64_t nextRpcId = 1;
    std::unordered_map<std::uint64_t, PendingRpc> pending;
    std::deque<std::uint64_t> sendOrder;
    bool startRequested = false;
    bool initialStartRequested = false;
    bool notifyRequested = false;
    bool stopping = false;
    bool threadJoining = false;
    bool threadJoined = false;
    std::thread::id threadId{}; // guarded by mutex (ASTRA-R4-CORE-6)
    Clock::time_point shutdownDeadline{};

    std::atomic<bool> activeWork{false};
    std::atomic<bool> restartPending{false};
    std::atomic<std::size_t> pendingCount{0};
    std::atomic<std::int64_t> currentPid{0};

    // Supervisor-thread-only process state:
    static constexpr int kMaxInitialStartFailures = 3;
    bool childRunning = false;
    bool childReady = false;
    bool childCleanExit = false;
    // W2-14: preserves restart intent across transient respawn failures once a scheduler was active.
    bool wantRunning = false;
    // FS-9: preserves initial startup intent across transient initial spawn/pre-ready failures
    // (bounded so a permanently broken binary does not spin forever or pin triggersActive).
    bool initialStartPending = false;
    int initialStartFailures = 0;
    Clock::time_point childStartedAt{};
    std::size_t backoffStep = 0;
    std::optional<Clock::time_point> nextRestartAt;
    std::string stdoutBuf;
    std::string stdinBuf;
    std::size_t stdinOffset = 0;

#if !defined(_WIN32)
    int wakePipe[2]{-1, -1};
    pid_t childPid = -1;
    int childStdinFd = -1;
    int childStdoutFd = -1;
#else
    HANDLE wakeEvent = nullptr;
    HANDLE childProcess = nullptr;
    HANDLE childStdinWrite = nullptr;
    HANDLE childStdoutRead = nullptr;
    HANDLE stdinWriteEvent = nullptr;
    HANDLE stdoutReadEvent = nullptr;
    OVERLAPPED stdinOv{};
    OVERLAPPED stdoutOv{};
    bool stdinWritePending = false;
    bool stdoutReadPending = false;
    std::string winInFlightWrite;
    std::array<char, 4096> winReadChunk{};
#endif

    std::thread thread;

    void shutdownRequest(Clock::time_point deadline) {
        const std::lock_guard lock(mutex);
        stopping = true;
        if (shutdownDeadline == Clock::time_point{} || deadline < shutdownDeadline) {
            shutdownDeadline = deadline;
        }
        wakeLocked();
    }

    // Must be called while holding `mutex` so wakePipe/wakeEvent cannot race with shutdown close.
    void wakeLocked() noexcept {
#if !defined(_WIN32)
        if (wakePipe[1] >= 0) {
            const char b = 1;
            (void)::write(wakePipe[1], &b, 1);
        }
#else
        if (wakeEvent != nullptr) {
            (void)SetEvent(wakeEvent);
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
#else
        if (wakeEvent != nullptr) {
            CloseHandle(wakeEvent);
            wakeEvent = nullptr;
        }
#endif
    }

    void drainWake() noexcept {
#if !defined(_WIN32)
        if (wakePipe[0] < 0) return;
        std::array<char, 64> buf{};
        for (;;) {
            const ssize_t r = ::read(wakePipe[0], buf.data(), buf.size());
            if (r > 0) continue;
            if (r < 0 && errno == EINTR) continue;
            break;
        }
#else
        if (wakeEvent != nullptr) {
            (void)ResetEvent(wakeEvent);
        }
#endif
    }

    bool hasPendingStdin() const noexcept {
#if !defined(_WIN32)
        return stdinOffset < stdinBuf.size();
#else
        return stdinWritePending || stdinOffset < stdinBuf.size();
#endif
    }

    // Non-blocking incremental write of queued control frames to child stdin (W2-3).
    // Returns false if the pipe broke or errored fatally.
    bool flushChildStdin() {
        if (!hasPendingStdin()) return true;
#if !defined(_WIN32)
        if (childStdinFd < 0) return false;
        while (stdinOffset < stdinBuf.size()) {
            const ssize_t n = ::write(childStdinFd, stdinBuf.data() + stdinOffset, stdinBuf.size() - stdinOffset);
            if (n > 0) {
                stdinOffset += static_cast<std::size_t>(n);
            } else if (n < 0 && errno == EINTR) {
                continue;
            } else if (n < 0 && (errno == EAGAIN || errno == EWOULDBLOCK)) {
                break;
            } else {
                return false;
            }
        }
        if (stdinOffset >= stdinBuf.size()) {
            stdinBuf.clear();
            stdinOffset = 0;
        } else if (stdinOffset > 65536) {
            stdinBuf.erase(0, stdinOffset);
            stdinOffset = 0;
        }
        return true;
#else
        if (childStdinWrite == nullptr || stdinWriteEvent == nullptr) return false;
        for (;;) {
            if (stdinWritePending) {
                DWORD written = 0;
                if (GetOverlappedResult(childStdinWrite, &stdinOv, &written, FALSE) == 0) {
                    const DWORD err = GetLastError();
                    if (err == ERROR_IO_INCOMPLETE) return true;
                    stdinWritePending = false;
                    winInFlightWrite.clear();
                    return false;
                }
                stdinWritePending = false;
                winInFlightWrite.clear();
            }
            if (stdinOffset >= stdinBuf.size()) {
                stdinBuf.clear();
                stdinOffset = 0;
                return true;
            }
            const std::size_t chunkLen = std::min<std::size_t>(stdinBuf.size() - stdinOffset, 65536);
            winInFlightWrite.assign(stdinBuf.data() + stdinOffset, chunkLen);
            stdinOffset += chunkLen;
            if (stdinOffset >= stdinBuf.size()) {
                stdinBuf.clear();
                stdinOffset = 0;
            } else if (stdinOffset > 65536) {
                stdinBuf.erase(0, stdinOffset);
                stdinOffset = 0;
            }
            (void)ResetEvent(stdinWriteEvent);
            stdinOv = OVERLAPPED{};
            stdinOv.hEvent = stdinWriteEvent;
            DWORD written = 0;
            if (WriteFile(childStdinWrite, winInFlightWrite.data(), static_cast<DWORD>(winInFlightWrite.size()), &written, &stdinOv) != 0) {
                winInFlightWrite.clear();
                continue;
            }
            const DWORD err = GetLastError();
            if (err == ERROR_IO_PENDING) {
                stdinWritePending = true;
                return true;
            }
            winInFlightWrite.clear();
            return false;
        }
#endif
    }

    // Scans incoming stdout bytes for '\n' BEFORE enforcing the per-frame 16 MiB cap so a
    // chunk that completes one valid frame and starts another is never rejected, and buffered
    // incomplete bytes are never rescanned (O(N), SCH-LOCK-10, ASTRA-R3-CORE-15).
    // Returns false only if a single frame exceeds kMaxStdoutBufBytes.
    bool consumeStdoutBytes(const char* data, std::size_t count) {
        std::size_t pos = 0;
        while (pos < count) {
            const void* found = std::memchr(data + pos, '\n', count - pos);
            if (found == nullptr) {
                const std::size_t rem = count - pos;
                if (stdoutBuf.size() > kMaxStdoutBufBytes || rem > kMaxStdoutBufBytes - stdoutBuf.size()) {
                    stdoutBuf.clear();
                    return false;
                }
                stdoutBuf.append(data + pos, rem);
                return true;
            }
            const std::size_t nlIdx = static_cast<std::size_t>(static_cast<const char*>(found) - data);
            const std::size_t segLen = nlIdx - pos;
            if (stdoutBuf.size() > kMaxStdoutBufBytes || segLen > kMaxStdoutBufBytes - stdoutBuf.size()) {
                stdoutBuf.clear();
                return false;
            }
            std::string_view lineView;
            if (stdoutBuf.empty()) {
                lineView = std::string_view(data + pos, segLen);
            } else {
                stdoutBuf.append(data + pos, segLen);
                lineView = stdoutBuf;
            }
            if (!lineView.empty() && lineView.back() == '\r') {
                lineView.remove_suffix(1);
            }
            pos = nlIdx + 1;
            handleChildLine(lineView);
            stdoutBuf.clear();
            if (stdoutBuf.capacity() > std::size_t{256} * 1024) {
                std::string().swap(stdoutBuf);
            }
            if (!childRunning) {
                return true;
            }
        }
        return true;
    }

#if defined(_WIN32)
    // Non-blocking overlapped stdout reader for Windows (W2-3).
    // Returns false on EOF or fatal pipe error.
    bool pumpChildStdoutWin() {
        if (childStdoutRead == nullptr || stdoutReadEvent == nullptr) return false;
        for (;;) {
            if (stdoutReadPending) {
                DWORD readBytes = 0;
                if (GetOverlappedResult(childStdoutRead, &stdoutOv, &readBytes, FALSE) == 0) {
                    const DWORD err = GetLastError();
                    if (err == ERROR_IO_INCOMPLETE) return true;
                    stdoutReadPending = false;
                    return false;
                }
                stdoutReadPending = false;
                if (readBytes == 0) return false;
                if (!consumeStdoutBytes(winReadChunk.data(), static_cast<std::size_t>(readBytes))) return false;
                if (!childRunning) return true;
            }
            (void)ResetEvent(stdoutReadEvent);
            stdoutOv = OVERLAPPED{};
            stdoutOv.hEvent = stdoutReadEvent;
            DWORD readBytes = 0;
            if (ReadFile(childStdoutRead, winReadChunk.data(), static_cast<DWORD>(winReadChunk.size()), &readBytes, &stdoutOv) != 0) {
                if (readBytes == 0) return false;
                if (!consumeStdoutBytes(winReadChunk.data(), static_cast<std::size_t>(readBytes))) return false;
                if (!childRunning) return true;
                continue;
            }
            const DWORD err = GetLastError();
            if (err == ERROR_IO_PENDING) {
                stdoutReadPending = true;
                return true;
            }
            return false;
        }
    }
#endif

    // Appends one JSON line to the bounded non-blocking outbound buffer (W2-3).
    // Returns false if buffer limit is exceeded or the pipe broke immediately.
    bool enqueueChildLine(const Json& msg) {
        const std::string line = msg.dump(-1, ' ', false, Json::error_handler_t::replace) + "\n";
        const std::size_t queued = stdinBuf.size() - stdinOffset;
        if (queued + line.size() > kMaxStdinBufBytes) {
            return false;
        }
        stdinBuf.append(line);
        return flushChildStdin();
    }

    void closeChildPipes() noexcept {
        stdinBuf.clear();
        stdinOffset = 0;
        stdoutBuf.clear();
#if !defined(_WIN32)
        if (childStdinFd >= 0) {
            ::close(childStdinFd);
            childStdinFd = -1;
        }
        if (childStdoutFd >= 0) {
            ::close(childStdoutFd);
            childStdoutFd = -1;
        }
#else
        if (childStdinWrite != nullptr) {
            if (stdinWritePending) {
                (void)CancelIoEx(childStdinWrite, &stdinOv);
                DWORD unused = 0;
                (void)GetOverlappedResult(childStdinWrite, &stdinOv, &unused, TRUE);
                stdinWritePending = false;
            }
            CloseHandle(childStdinWrite);
            childStdinWrite = nullptr;
        }
        winInFlightWrite.clear();
        if (childStdoutRead != nullptr) {
            if (stdoutReadPending) {
                (void)CancelIoEx(childStdoutRead, &stdoutOv);
                DWORD unused = 0;
                (void)GetOverlappedResult(childStdoutRead, &stdoutOv, &unused, TRUE);
                stdoutReadPending = false;
            }
            CloseHandle(childStdoutRead);
            childStdoutRead = nullptr;
        }
        if (stdinWriteEvent != nullptr) {
            CloseHandle(stdinWriteEvent);
            stdinWriteEvent = nullptr;
        }
        if (stdoutReadEvent != nullptr) {
            CloseHandle(stdoutReadEvent);
            stdoutReadEvent = nullptr;
        }
#endif
    }

    void settleAllPending(const WireError& err) {
        std::vector<std::function<void(TriggerRpcOutcome)>> callbacks;
        {
            const std::lock_guard lock(mutex);
            callbacks.reserve(pending.size());
            for (auto& [id, rpc] : pending) {
                if (rpc.done) callbacks.push_back(std::move(rpc.done));
            }
            pending.clear();
            sendOrder.clear();
            pendingCount.store(0, std::memory_order_relaxed);
        }
        for (auto& cb : callbacks) {
            cb(TriggerRpcOutcome{err, Json::object()});
        }
    }

    void scheduleBackoff(bool keepAliveForRestart) {
        const int delayMs = kBackoffMs[std::min(backoffStep, kBackoffMs.size() - 1)];
        if (backoffStep + 1 < kBackoffMs.size()) ++backoffStep;
        nextRestartAt = Clock::now() + std::chrono::milliseconds(delayMs);
        restartPending.store(keepAliveForRestart, std::memory_order_relaxed);
    }

    bool consumeFailureRetryIntent(bool wasReady) noexcept {
        if (wasReady || wantRunning) {
            wantRunning = true;
            initialStartPending = false;
            initialStartFailures = 0;
            return true;
        }
        if (initialStartPending) {
            ++initialStartFailures;
            if (initialStartFailures < kMaxInitialStartFailures) {
                return true;
            }
            initialStartPending = false;
        }
        return false;
    }

    bool flushPendingRpcs() {
        if (!childRunning || !childReady) return true;
        std::vector<Json> frames;
        {
            const std::lock_guard lock(mutex);
            while (!sendOrder.empty()) {
                const std::uint64_t id = sendOrder.front();
                sendOrder.pop_front();
                const auto it = pending.find(id);
                if (it == pending.end() || it->second.sent) continue;
                it->second.sent = true;
                frames.push_back(Json{
                    {"type", "rpc"},
                    {"id", it->second.id},
                    {"method", it->second.method},
                    {"userId", it->second.userId},
                    {"params", it->second.params},
                });
            }
        }
        for (const auto& frame : frames) {
            if (!enqueueChildLine(frame)) {
                return false;
            }
        }
        return true;
    }

    bool spawnChild() {
        if (childRunning) return true;
        if (!isExecutableFile(options.schedulerPath)) {
            settleAllPending(WireError::make(ErrorCode::Internal, "nodetool-scheduler executable not found"));
            scheduleBackoff(consumeFailureRetryIntent(false));
            return false;
        }

        std::vector<std::string> argvStrings;
        argvStrings.push_back(wire::pathUtf8(options.schedulerPath));
        argvStrings.push_back("--database");
        argvStrings.push_back(wire::pathUtf8(options.database));
        argvStrings.push_back("--sweep-ms");
        argvStrings.push_back(std::to_string(std::max<std::int64_t>(50, options.sweepInterval.count())));
        argvStrings.push_back("--idle-exit-ms");
        argvStrings.push_back(std::to_string(std::max<std::int64_t>(0, options.idleExitGrace.count())));
        if (!options.graphRunner.empty()) {
            argvStrings.push_back("--graph-runner");
            argvStrings.push_back(wire::pathUtf8(options.graphRunner));
        }
        if (!options.pythonWorkerUrl.empty()) {
            argvStrings.push_back("--python-worker-url");
            argvStrings.push_back(options.pythonWorkerUrl);
        }
        // ASTRA-F-CPP-2: pass options.pythonWorkerToken via child environment
        // (NODETOOL_PYTHON_WORKER_TOKEN) instead of argv.
        if (!options.pythonWorkerCmd.empty()) {
            argvStrings.push_back("--python-worker-cmd");
            argvStrings.push_back(options.pythonWorkerCmd);
        }
        if (!options.backgroundSweeps) {
            argvStrings.push_back("--no-background-sweeps");
        }

#if !defined(_WIN32)
        int inPipe[2]{-1, -1};
        int outPipe[2]{-1, -1};
        if (::pipe(inPipe) != 0) {
            settleAllPending(WireError::make(ErrorCode::Internal, "failed to create scheduler stdin pipe"));
            scheduleBackoff(consumeFailureRetryIntent(false));
            return false;
        }
        if (::pipe(outPipe) != 0) {
            ::close(inPipe[0]);
            ::close(inPipe[1]);
            settleAllPending(WireError::make(ErrorCode::Internal, "failed to create scheduler stdout pipe"));
            scheduleBackoff(consumeFailureRetryIntent(false));
            return false;
        }
        if (!setCloexecChecked(inPipe[0]) || !setCloexecChecked(inPipe[1]) ||
            !setCloexecChecked(outPipe[0]) || !setCloexecChecked(outPipe[1])) {
            ::close(inPipe[0]);
            ::close(inPipe[1]);
            ::close(outPipe[0]);
            ::close(outPipe[1]);
            settleAllPending(WireError::make(ErrorCode::Internal, "failed to configure scheduler control pipes"));
            scheduleBackoff(consumeFailureRetryIntent(false));
            return false;
        }

        // Prepare everything before fork so the child only calls async-signal-safe functions
        // and never inherits writer.lock, SQLite handles, listener sockets, or status channels.
        std::vector<char*> argv;
        argv.reserve(argvStrings.size() + 1);
        for (auto& s : argvStrings) argv.push_back(s.data());
        argv.push_back(nullptr);
        std::vector<std::string> envStrings = buildChildEnvWithToken(options.pythonWorkerToken);
        std::vector<char*> envp;
        envp.reserve(envStrings.size() + 1);
        for (auto& s : envStrings) envp.push_back(s.data());
        envp.push_back(nullptr);
        const char* exePath = argv[0];
        long maxFd = ::sysconf(_SC_OPEN_MAX);
        if (maxFd < 0 || maxFd > 65536) maxFd = 65536;

        const pid_t pid = ::fork();
        if (pid < 0) {
            ::close(inPipe[0]);
            ::close(inPipe[1]);
            ::close(outPipe[0]);
            ::close(outPipe[1]);
            settleAllPending(WireError::make(ErrorCode::Internal, "fork failed while starting nodetool-scheduler"));
            scheduleBackoff(consumeFailureRetryIntent(false));
            return false;
        }
        if (pid == 0) {
            (void)::setpgid(0, 0);
            (void)::dup2(inPipe[0], STDIN_FILENO);
            (void)::dup2(outPipe[1], STDOUT_FILENO);
            for (int fd = 3; fd < maxFd; ++fd) (void)::close(fd);
            ::execve(exePath, argv.data(), envp.data());
            ::_exit(127);
        }

        (void)::setpgid(pid, pid);
        ::close(inPipe[0]);
        ::close(outPipe[1]);
        // W2-3 & ASTRA-R4-CORE-12: verify nonblocking setup on both control pipes so drain/write
        // loops can never block on a still-blocking descriptor.
        if (!setNonBlockingChecked(inPipe[1]) || !setNonBlockingChecked(outPipe[0])) {
            ::close(inPipe[1]);
            ::close(outPipe[0]);
            if (::kill(-pid, SIGTERM) != 0) (void)::kill(pid, SIGTERM);
            int status = 0;
            const auto killAt = Clock::now() + std::chrono::milliseconds(500);
            for (;;) {
                const pid_t r = ::waitpid(pid, &status, WNOHANG);
                if (r == pid || (r < 0 && errno != EINTR)) break;
                if (Clock::now() >= killAt) {
                    if (::kill(-pid, SIGKILL) != 0) (void)::kill(pid, SIGKILL);
                    (void)::waitpid(pid, &status, 0);
                    break;
                }
                std::this_thread::sleep_for(std::chrono::milliseconds(10));
            }
            settleAllPending(WireError::make(ErrorCode::Internal, "failed to configure nonblocking scheduler control pipes"));
            scheduleBackoff(consumeFailureRetryIntent(false));
            return false;
        }
        childPid = pid;
        childStdinFd = inPipe[1];
        childStdoutFd = outPipe[0];
        childRunning = true;
        childReady = false;
        childCleanExit = false;
        childStartedAt = Clock::now();
        stdoutBuf.clear();
        stdinBuf.clear();
        stdinOffset = 0;
        currentPid.store(static_cast<std::int64_t>(pid), std::memory_order_relaxed);
        nextRestartAt.reset();
        restartPending.store(false, std::memory_order_relaxed);
        return true;
#else
        HANDLE inWrite = nullptr;
        HANDLE inRead = nullptr;
        HANDLE outRead = nullptr;
        HANDLE outWrite = nullptr;
        if (!createOverlappedPipePair(true, inWrite, inRead)) {
            settleAllPending(WireError::make(ErrorCode::Internal, "failed to create scheduler stdin pipe"));
            scheduleBackoff(consumeFailureRetryIntent(false));
            return false;
        }
        if (!createOverlappedPipePair(false, outRead, outWrite)) {
            CloseHandle(inWrite);
            CloseHandle(inRead);
            settleAllPending(WireError::make(ErrorCode::Internal, "failed to create scheduler stdout pipe"));
            scheduleBackoff(consumeFailureRetryIntent(false));
            return false;
        }
        HANDLE inEvt = CreateEventW(nullptr, TRUE, FALSE, nullptr);
        HANDLE outEvt = CreateEventW(nullptr, TRUE, FALSE, nullptr);
        if (inEvt == nullptr || outEvt == nullptr) {
            if (inEvt != nullptr) CloseHandle(inEvt);
            if (outEvt != nullptr) CloseHandle(outEvt);
            CloseHandle(inWrite);
            CloseHandle(inRead);
            CloseHandle(outRead);
            CloseHandle(outWrite);
            settleAllPending(WireError::make(ErrorCode::Internal, "failed to create scheduler overlapped pipe events"));
            scheduleBackoff(consumeFailureRetryIntent(false));
            return false;
        }

        std::vector<std::wstring> wargs;
        wargs.push_back(options.schedulerPath.wstring());
        wargs.push_back(L"--database");
        wargs.push_back(options.database.wstring());
        wargs.push_back(L"--sweep-ms");
        wargs.push_back(std::to_wstring(std::max<std::int64_t>(50, options.sweepInterval.count())));
        wargs.push_back(L"--idle-exit-ms");
        wargs.push_back(std::to_wstring(std::max<std::int64_t>(0, options.idleExitGrace.count())));
        if (!options.graphRunner.empty()) {
            wargs.push_back(L"--graph-runner");
            wargs.push_back(options.graphRunner.wstring());
        }
        if (!options.pythonWorkerUrl.empty()) {
            wargs.push_back(L"--python-worker-url");
            wargs.push_back(utf8ToWide(options.pythonWorkerUrl));
        }
        // ASTRA-F-CPP-2: pass options.pythonWorkerToken via child environment
        // (NODETOOL_PYTHON_WORKER_TOKEN) instead of command line.
        if (!options.pythonWorkerCmd.empty()) {
            wargs.push_back(L"--python-worker-cmd");
            wargs.push_back(utf8ToWide(options.pythonWorkerCmd));
        }
        if (!options.backgroundSweeps) {
            wargs.push_back(L"--no-background-sweeps");
        }
        std::wstring cmd;
        for (std::size_t i = 0; i < wargs.size(); ++i) {
            if (i > 0) cmd.push_back(L' ');
            cmd += quoteWindowsArg(wargs[i]);
        }

        std::vector<wchar_t> envBlock = buildWideChildEnvWithToken(utf8ToWide(options.pythonWorkerToken));
        STARTUPINFOW si{};
        si.cb = sizeof(si);
        si.dwFlags = STARTF_USESTDHANDLES;
        si.hStdInput = inRead;
        si.hStdOutput = outWrite;
        si.hStdError = GetStdHandle(STD_ERROR_HANDLE);
        PROCESS_INFORMATION pi{};
        const BOOL ok = CreateProcessW(options.schedulerPath.c_str(), cmd.data(), nullptr, nullptr, TRUE,
                                       CREATE_NO_WINDOW | CREATE_UNICODE_ENVIRONMENT, envBlock.data(), nullptr, &si, &pi);
        CloseHandle(inRead);
        CloseHandle(outWrite);
        if (ok == 0) {
            CloseHandle(inEvt);
            CloseHandle(outEvt);
            CloseHandle(inWrite);
            CloseHandle(outRead);
            settleAllPending(WireError::make(ErrorCode::Internal, "CreateProcessW failed while starting nodetool-scheduler"));
            scheduleBackoff(consumeFailureRetryIntent(false));
            return false;
        }
        CloseHandle(pi.hThread);
        childProcess = pi.hProcess;
        childStdinWrite = inWrite;
        childStdoutRead = outRead;
        stdinWriteEvent = inEvt;
        stdoutReadEvent = outEvt;
        stdinWritePending = false;
        stdoutReadPending = false;
        winInFlightWrite.clear();
        childRunning = true;
        childReady = false;
        childCleanExit = false;
        childStartedAt = Clock::now();
        stdoutBuf.clear();
        stdinBuf.clear();
        stdinOffset = 0;
        currentPid.store(static_cast<std::int64_t>(pi.dwProcessId), std::memory_order_relaxed);
        nextRestartAt.reset();
        restartPending.store(false, std::memory_order_relaxed);
        if (!pumpChildStdoutWin()) {
            reapExitedChild(false);
            return false;
        }
        return true;
#endif
    }

    void handleChildLine(std::string_view line) {
        if (line.empty()) return;
        const Json msg = Json::parse(line, nullptr, false);
        if (!msg.is_object()) return;
        const std::string type = msg.value("type", std::string());
        if (type == "ready") {
            childReady = true;
            initialStartPending = false;
            initialStartFailures = 0;
            if (msg.contains("active") && msg["active"].is_boolean()) {
                const bool active = msg["active"].get<bool>();
                activeWork.store(active, std::memory_order_relaxed);
                wantRunning = active;
            }
            if (!flushPendingRpcs()) {
                reapExitedChild(false);
            }
            return;
        }
        if (type == "state") {
            if (msg.contains("active") && msg["active"].is_boolean()) {
                const bool active = msg["active"].get<bool>();
                activeWork.store(active, std::memory_order_relaxed);
                wantRunning = active;
            }
            return;
        }
        if (type == "idle_exit") {
            childCleanExit = true;
            wantRunning = false;
            initialStartPending = false;
            initialStartFailures = 0;
            activeWork.store(false, std::memory_order_relaxed);
            return;
        }
        if (type == "reply") {
            if (msg.contains("active") && msg["active"].is_boolean()) {
                const bool active = msg["active"].get<bool>();
                activeWork.store(active, std::memory_order_relaxed);
                wantRunning = active;
            }
            if (!msg.contains("id") || !msg["id"].is_number_unsigned()) return;
            const std::uint64_t id = msg["id"].get<std::uint64_t>();
            std::function<void(TriggerRpcOutcome)> cb;
            {
                const std::lock_guard lock(mutex);
                const auto it = pending.find(id);
                if (it != pending.end()) {
                    cb = std::move(it->second.done);
                    pending.erase(it);
                    pendingCount.store(pending.size(), std::memory_order_relaxed);
                }
            }
            if (!cb) return;
            TriggerRpcOutcome outcome;
            if (msg.value("ok", false)) {
                outcome.result = msg.contains("result") ? msg["result"] : Json::object();
            } else if (msg.contains("error") && msg["error"].is_object()) {
                if (auto parsed = wire::parseWireError(msg["error"])) {
                    outcome.error = std::move(parsed).value();
                } else {
                    outcome.error = WireError::make(ErrorCode::Internal, "trigger scheduler returned malformed error");
                }
            } else {
                outcome.error = WireError::make(ErrorCode::Internal, "trigger scheduler request failed");
            }
            cb(std::move(outcome));
        }
    }

    void reapExitedChild(bool forcedShutdown) {
        if (!childRunning) return;
        const bool wasReady = childReady;
        closeChildPipes();
        bool exitedZero = false;
#if !defined(_WIN32)
        int status = 0;
        if (childPid > 0) {
            const auto killAt = Clock::now() + std::chrono::milliseconds(500);
            bool reaped = false;
            while (!reaped) {
                const pid_t r = ::waitpid(childPid, &status, WNOHANG);
                if (r == childPid) {
                    reaped = true;
                    break;
                }
                if (r < 0 && errno != EINTR) {
                    reaped = true;
                    break;
                }
                if (Clock::now() >= killAt) {
                    (void)::kill(childPid, SIGKILL);
                    (void)::waitpid(childPid, &status, 0);
                    reaped = true;
                    break;
                }
                std::this_thread::sleep_for(std::chrono::milliseconds(10));
            }
            exitedZero = WIFEXITED(status) && WEXITSTATUS(status) == 0;
            childPid = -1;
        }
#else
        if (childProcess != nullptr) {
            if (WaitForSingleObject(childProcess, 500) != WAIT_OBJECT_0) {
                TerminateProcess(childProcess, 1);
                WaitForSingleObject(childProcess, 2000);
            }
            DWORD exitCode = 1;
            if (GetExitCodeProcess(childProcess, &exitCode) != 0) {
                exitedZero = (exitCode == 0);
            }
            CloseHandle(childProcess);
            childProcess = nullptr;
        }
#endif
        // ASTRA-R4-CORE-5: an active child that exits without sending `idle_exit` is unexpected
        // even if its exit status happens to be 0; preserve restart intent rather than clearing it.
        const bool wasClean =
            childCleanExit || (exitedZero && !wantRunning && !activeWork.load(std::memory_order_relaxed));
        const auto livedFor = Clock::now() - childStartedAt;
        childRunning = false;
        childReady = false;
        childCleanExit = false;
        currentPid.store(0, std::memory_order_relaxed);

        // Settle every in-flight or queued RPC that was waiting on the exited scheduler.
        settleAllPending(WireError::make(
            forcedShutdown ? ErrorCode::ShuttingDown : ErrorCode::Internal,
            forcedShutdown ? "daemon is shutting down" : "trigger scheduler exited before replying"));

        if (forcedShutdown) {
            wantRunning = false;
            initialStartPending = false;
            initialStartFailures = 0;
            activeWork.store(false, std::memory_order_relaxed);
            restartPending.store(false, std::memory_order_relaxed);
            nextRestartAt.reset();
            return;
        }

        if (wasClean) {
            backoffStep = 0;
            wantRunning = false;
            initialStartPending = false;
            initialStartFailures = 0;
            activeWork.store(false, std::memory_order_relaxed);
            restartPending.store(false, std::memory_order_relaxed);
            nextRestartAt.reset();
            return;
        }

        // Unexpected exit (crash or signal) while daemon is serving: restart with backoff.
        // W2-14 & FS-9: preserve restart intent across transient respawn failures for both
        // previously active schedulers and bounded initial-start retries.
        if (livedFor >= std::chrono::seconds(10)) {
            backoffStep = 0;
        }
        scheduleBackoff(consumeFailureRetryIntent(wasReady));
    }

    void stopChildForShutdown(Clock::time_point deadline) {
        if (!childRunning) {
            wantRunning = false;
            initialStartPending = false;
            initialStartFailures = 0;
            activeWork.store(false, std::memory_order_relaxed);
            restartPending.store(false, std::memory_order_relaxed);
            nextRestartAt.reset();
            settleAllPending(WireError::make(ErrorCode::ShuttingDown, "daemon is shutting down"));
            return;
        }
        // W2-3: non-blocking shutdown notification; never block waiting for a wedged child to read stdin.
        // Settle all pending RPCs immediately so callers are unblocked even while the child drains.
        settleAllPending(WireError::make(ErrorCode::ShuttingDown, "daemon is shutting down"));
        (void)enqueueChildLine(Json{{"type", "shutdown"}});
#if !defined(_WIN32)
        if (childStdinFd >= 0 && hasPendingStdin()) {
            pollfd pfd{childStdinFd, POLLOUT, 0};
            if (::poll(&pfd, 1, 50) > 0 && (pfd.revents & POLLOUT) != 0) {
                (void)flushChildStdin();
            }
        }
        if (childStdinFd >= 0) {
            ::close(childStdinFd);
            childStdinFd = -1;
        }
        stdinBuf.clear();
        stdinOffset = 0;
        bool sentTerm = false;
        const auto termAt = std::min(deadline, Clock::now() + std::chrono::milliseconds(1500));
        const auto killAt = std::min(deadline, Clock::now() + std::chrono::milliseconds(3000));
        int status = 0;
        while (childPid > 0) {
            const pid_t r = ::waitpid(childPid, &status, WNOHANG);
            if (r == childPid || (r < 0 && errno != EINTR)) {
                childPid = -1;
                break;
            }
            const auto now = Clock::now();
            if (now >= killAt) {
                if (::kill(-childPid, SIGKILL) != 0) (void)::kill(childPid, SIGKILL);
                (void)::waitpid(childPid, &status, 0);
                childPid = -1;
                break;
            }
            if (!sentTerm && now >= termAt) {
                if (::kill(-childPid, SIGTERM) != 0) (void)::kill(childPid, SIGTERM);
                sentTerm = true;
            }
            // ASTRA-R3-CORE-13: keep draining child stdout during shutdown so a large
            // in-flight response cannot fill the pipe buffer and stall graceful exit.
            if (childStdoutFd >= 0) {
                pollfd pfd{childStdoutFd, POLLIN, 0};
                const int pr = ::poll(&pfd, 1, 15);
                if (pr > 0) {
                    std::array<char, 4096> discard{};
                    for (;;) {
                        const ssize_t n = ::read(childStdoutFd, discard.data(), discard.size());
                        if (n > 0) continue;
                        if (n == 0 || (n < 0 && errno != EAGAIN && errno != EWOULDBLOCK && errno != EINTR)) {
                            ::close(childStdoutFd);
                            childStdoutFd = -1;
                        }
                        break;
                    }
                }
            } else {
                std::this_thread::sleep_for(std::chrono::milliseconds(15));
            }
        }
        closeChildPipes();
#else
        // W2-3: allow at most 50ms for the overlapped shutdown frame to drain, then cancel & close stdin
        // so a wedged child can never block shutdown.
        if (childStdinWrite != nullptr && stdinWritePending && stdinWriteEvent != nullptr) {
            (void)WaitForSingleObject(stdinWriteEvent, 50);
        }
        if (childStdinWrite != nullptr) {
            if (stdinWritePending) {
                (void)CancelIoEx(childStdinWrite, &stdinOv);
                DWORD unused = 0;
                (void)GetOverlappedResult(childStdinWrite, &stdinOv, &unused, TRUE);
                stdinWritePending = false;
            }
            CloseHandle(childStdinWrite);
            childStdinWrite = nullptr;
        }
        winInFlightWrite.clear();
        stdinBuf.clear();
        stdinOffset = 0;
        if (childProcess != nullptr) {
            const auto killAt = std::min(deadline, Clock::now() + std::chrono::milliseconds(3000));
            bool exited = false;
            // ASTRA-R3-CORE-13: keep draining overlapped child stdout while waiting for child exit.
            while (!exited) {
                if (childStdoutRead != nullptr && stdoutReadEvent != nullptr) {
                    for (;;) {
                        if (stdoutReadPending) {
                            DWORD readBytes = 0;
                            if (GetOverlappedResult(childStdoutRead, &stdoutOv, &readBytes, FALSE) == 0) {
                                if (GetLastError() == ERROR_IO_INCOMPLETE) break;
                                stdoutReadPending = false;
                                CloseHandle(childStdoutRead);
                                childStdoutRead = nullptr;
                                break;
                            }
                            stdoutReadPending = false;
                            if (readBytes == 0) {
                                CloseHandle(childStdoutRead);
                                childStdoutRead = nullptr;
                                break;
                            }
                        }
                        (void)ResetEvent(stdoutReadEvent);
                        stdoutOv = OVERLAPPED{};
                        stdoutOv.hEvent = stdoutReadEvent;
                        DWORD readBytes = 0;
                        if (ReadFile(childStdoutRead, winReadChunk.data(),
                                     static_cast<DWORD>(winReadChunk.size()), &readBytes, &stdoutOv) != 0) {
                            if (readBytes == 0) {
                                CloseHandle(childStdoutRead);
                                childStdoutRead = nullptr;
                                break;
                            }
                            continue;
                        }
                        if (GetLastError() == ERROR_IO_PENDING) {
                            stdoutReadPending = true;
                            break;
                        }
                        CloseHandle(childStdoutRead);
                        childStdoutRead = nullptr;
                        break;
                    }
                }
                const auto now = Clock::now();
                if (now >= killAt) break;
                const auto remMs = std::chrono::duration_cast<std::chrono::milliseconds>(killAt - now).count();
                const DWORD waitMs = static_cast<DWORD>(std::clamp<std::int64_t>(remMs, 1, 50));
                std::array<HANDLE, 2> handles{};
                DWORD nHandles = 0;
                handles[nHandles++] = childProcess;
                if (childStdoutRead != nullptr && stdoutReadPending && stdoutReadEvent != nullptr) {
                    handles[nHandles++] = stdoutReadEvent;
                }
                const DWORD wr = WaitForMultipleObjects(nHandles, handles.data(), FALSE, waitMs);
                if (wr == WAIT_OBJECT_0) {
                    exited = true;
                }
            }
            if (!exited && WaitForSingleObject(childProcess, 0) != WAIT_OBJECT_0) {
                TerminateProcess(childProcess, 1);
                WaitForSingleObject(childProcess, 2000);
            }
            CloseHandle(childProcess);
            childProcess = nullptr;
        }
        closeChildPipes();
#endif
        childRunning = false;
        childReady = false;
        childCleanExit = false;
        wantRunning = false;
        initialStartPending = false;
        initialStartFailures = 0;
        currentPid.store(0, std::memory_order_relaxed);
        activeWork.store(false, std::memory_order_relaxed);
        restartPending.store(false, std::memory_order_relaxed);
        nextRestartAt.reset();
        settleAllPending(WireError::make(ErrorCode::ShuttingDown, "daemon is shutting down"));
    }

    void loop() {
        {
            const std::lock_guard lock(mutex);
            threadId = std::this_thread::get_id();
        }
        for (;;) {
            bool doStop = false;
            Clock::time_point stopDeadline{};
            bool doStart = false;
            bool doInitialStart = false;
            bool doNotify = false;
            bool hasPending = false;
            {
                const std::lock_guard lock(mutex);
                doStop = stopping;
                stopDeadline = shutdownDeadline;
                doStart = startRequested;
                startRequested = false;
                doInitialStart = initialStartRequested;
                initialStartRequested = false;
                doNotify = notifyRequested;
                notifyRequested = false;
                hasPending = !pending.empty();
            }

            if (doStop) {
                stopChildForShutdown(stopDeadline);
                return;
            }

            if (doInitialStart) {
                initialStartPending = true;
                initialStartFailures = 0;
                if (!childRunning && nextRestartAt.has_value()) {
                    restartPending.store(true, std::memory_order_relaxed);
                }
            }

            // W2-14: honor restart backoff on ALL spawn paths (never spin on failing launches).
            const auto now = Clock::now();
            const bool backoffElapsed = !nextRestartAt || now >= *nextRestartAt;
            const bool restartDue = nextRestartAt.has_value() && now >= *nextRestartAt &&
                                    (restartPending.load(std::memory_order_relaxed) || hasPending || doStart);
            if (!childRunning && backoffElapsed && (doStart || hasPending || restartDue)) {
                (void)spawnChild();
            }

            if (childRunning && childReady) {
                if (!flushPendingRpcs()) {
                    reapExitedChild(false);
                } else if (doNotify && !enqueueChildLine(Json{{"type", "notify"}})) {
                    reapExitedChild(false);
                }
            }

            // W2-14 & W2P2-NEW7: compute poll timeout without spinning at 1ms on an expired idle deadline.
            const bool needRespawn = restartPending.load(std::memory_order_relaxed) || hasPending;
            int timeoutMs = 200;
            if (childRunning) {
                timeoutMs = 100;
            } else if (nextRestartAt) {
                const auto nowPoll = Clock::now();
                if (nowPoll >= *nextRestartAt) {
                    if (!needRespawn) {
                        nextRestartAt.reset();
                    } else {
                        timeoutMs = 1;
                    }
                } else if (needRespawn) {
                    const auto rem = std::chrono::duration_cast<std::chrono::milliseconds>(*nextRestartAt - nowPoll).count();
                    timeoutMs = static_cast<int>(std::clamp<std::int64_t>(rem, 1, 100));
                }
            }

#if !defined(_WIN32)
            std::array<pollfd, 3> fds{};
            nfds_t nfds = 0;
            if (wakePipe[0] >= 0) fds[nfds++] = pollfd{wakePipe[0], POLLIN, 0};
            const nfds_t outIdx = nfds;
            if (childRunning && childStdoutFd >= 0) fds[nfds++] = pollfd{childStdoutFd, POLLIN, 0};
            const nfds_t inIdx = nfds;
            if (childRunning && childStdinFd >= 0 && hasPendingStdin()) fds[nfds++] = pollfd{childStdinFd, POLLOUT, 0};

            const int pr = ::poll(fds.data(), nfds, timeoutMs);
            if (pr > 0) {
                if (wakePipe[0] >= 0 && (fds[0].revents & POLLIN) != 0) {
                    drainWake();
                }
                if (childRunning && childStdinFd >= 0 && inIdx < nfds &&
                    (fds[inIdx].revents & (POLLOUT | POLLHUP | POLLERR | POLLNVAL)) != 0) {
                    if (!flushChildStdin()) {
                        reapExitedChild(false);
                    }
                }
                if (childRunning && childStdoutFd >= 0 && outIdx < nfds &&
                    (fds[outIdx].revents & (POLLIN | POLLHUP | POLLERR | POLLNVAL)) != 0) {
                    bool eof = false;
                    bool overflow = false;
                    char chunk[4096];
                    for (;;) {
                        const ssize_t n = ::read(childStdoutFd, chunk, sizeof(chunk));
                        if (n > 0) {
                            if (!consumeStdoutBytes(chunk, static_cast<std::size_t>(n))) {
                                overflow = true;
                                break;
                            }
                            if (!childRunning) break;
                        } else if (n == 0) {
                            eof = true;
                            break;
                        } else {
                            if (errno == EAGAIN || errno == EWOULDBLOCK || errno == EINTR) break;
                            eof = true;
                            break;
                        }
                    }
                    if (childRunning && (eof || overflow)) {
                        reapExitedChild(false);
                    }
                }
            }
#else
            // W2-3: wait on wakeEvent + overlapped stdout/stdin events + childProcess so shutdown always wakes immediately.
            std::array<HANDLE, 4> waitHandles{};
            DWORD nHandles = 0;
            if (wakeEvent != nullptr) waitHandles[nHandles++] = wakeEvent;
            if (childRunning && stdoutReadPending && stdoutReadEvent != nullptr) waitHandles[nHandles++] = stdoutReadEvent;
            if (childRunning && stdinWritePending && stdinWriteEvent != nullptr) waitHandles[nHandles++] = stdinWriteEvent;
            if (childRunning && childProcess != nullptr) waitHandles[nHandles++] = childProcess;

            if (nHandles > 0) {
                (void)WaitForMultipleObjects(nHandles, waitHandles.data(), FALSE, static_cast<DWORD>(timeoutMs));
                drainWake();
            } else {
                std::this_thread::sleep_for(std::chrono::milliseconds(timeoutMs));
            }

            if (childRunning) {
                if (hasPendingStdin() && !flushChildStdin()) {
                    reapExitedChild(false);
                } else if (!pumpChildStdoutWin()) {
                    reapExitedChild(false);
                } else if (childProcess != nullptr && WaitForSingleObject(childProcess, 0) == WAIT_OBJECT_0) {
                    reapExitedChild(false);
                }
            }
#endif
        }
    }
};

fs::path SchedulerSupervisor::discoverScheduler(const fs::path& explicitPath) {
    if (!explicitPath.empty()) {
        if (!isValidatedAbsolutePath(explicitPath) || !isExecutableFile(explicitPath)) return {};
        return canonicalizeIfPossible(explicitPath);
    }
    // NOLINTNEXTLINE(concurrency-mt-unsafe): startup-only env read
    if (const char* env = std::getenv("NODETOOL_SCHEDULER_PATH"); env != nullptr && env[0] != '\0') {
        if (!isValidatedAbsolutePathString(env)) return {};
        const fs::path p = wire::pathFromUtf8(env);
        if (!isExecutableFile(p)) return {};
        return canonicalizeIfPossible(p);
    }

#if defined(_WIN32)
    constexpr const char* kBin = "nodetool-scheduler.exe";
#else
    constexpr const char* kBin = "nodetool-scheduler";
#endif
    const fs::path exeDir = currentExecutableDir();
    if (!exeDir.empty()) {
        const std::array<fs::path, 4> candidates{
            exeDir / kBin,
            exeDir / "../Helpers" / kBin,
            exeDir / "../scheduler" / kBin,
            exeDir / "scheduler" / kBin,
        };
        for (const auto& candidate : candidates) {
            if (isExecutableFile(candidate)) {
                return canonicalizeIfPossible(candidate);
            }
        }
    }
    return {};
}

fs::path SchedulerSupervisor::discoverGraphRunner(const fs::path& explicitPath) {
    if (!explicitPath.empty()) {
        if (!isValidatedAbsolutePath(explicitPath) || !isExecutableFile(explicitPath)) return {};
        return canonicalizeIfPossible(explicitPath);
    }
    // NOLINTNEXTLINE(concurrency-mt-unsafe): startup-only env read
    if (const char* env = std::getenv("NODETOOL_GRAPH_RUNNER_PATH"); env != nullptr && env[0] != '\0') {
        if (!isValidatedAbsolutePathString(env)) return {};
        const fs::path p = wire::pathFromUtf8(env);
        if (!isExecutableFile(p)) return {};
        return canonicalizeIfPossible(p);
    }
    // NOLINTNEXTLINE(concurrency-mt-unsafe): startup-only env read
    if (const char* env = std::getenv("NODETOOL_GRAPH_RUNNER"); env != nullptr && env[0] != '\0') {
        if (!isValidatedAbsolutePathString(env)) return {};
        const fs::path p = wire::pathFromUtf8(env);
        if (!isExecutableFile(p)) return {};
        return canonicalizeIfPossible(p);
    }

#if defined(_WIN32)
    constexpr const char* kBin = "nodetool-graph-runner.exe";
#else
    constexpr const char* kBin = "nodetool-graph-runner";
#endif
    const fs::path exeDir = currentExecutableDir();
    if (!exeDir.empty()) {
        const std::array<fs::path, 7> candidates{
            exeDir / kBin,
            exeDir / "../Helpers" / kBin,
            exeDir / "graph-runner" / kBin,
            exeDir / "../graph-runner" / kBin,
            exeDir / "../../graph-runner/build" / kBin,
            exeDir / "../../../graph-runner/build" / kBin,
            exeDir / "../../node-editor/build-release/graph-runner" / kBin,
        };
        for (const auto& candidate : candidates) {
            if (isExecutableFile(candidate)) {
                return canonicalizeIfPossible(candidate);
            }
        }
    }
    return {};
}

// ASTRA2-7: validate guest bundle + sibling `<stem>.assets/` directory as one
// compatibility unit. An independent guest is accepted ONLY via an explicit
// validated absolute `NODETOOL_GUEST_BUNDLE` override (with `<stem>.assets/`);
// otherwise only own-unit companion locations beside `runnerPath` are probed.
fs::path SchedulerSupervisor::discoverGuestBundle(const fs::path& runnerPath) {
    // NOLINTNEXTLINE(concurrency-mt-unsafe): startup-only env read
    if (const char* env = std::getenv("NODETOOL_GUEST_BUNDLE"); env != nullptr && env[0] != '\0') {
        if (!isValidatedAbsolutePathString(env)) return {};
        const fs::path p = wire::pathFromUtf8(env);
        std::error_code ec;
        if (!fs::is_regular_file(p, ec) || ec) return {};
        if (!hasGuestAssetsDir(p)) return {};
        return canonicalizeIfPossible(p);
    }
    if (runnerPath.empty() || !isValidatedAbsolutePath(runnerPath) || !isExecutableFile(runnerPath)) {
        return {};
    }
    const fs::path runnerDir = runnerPath.parent_path();
    std::vector<fs::path> candidates{
        runnerDir / "guest.bin",
        runnerDir / "guest.js",
        runnerDir / "modules" / "guest.bin",
        runnerDir / "modules" / "guest.js",
    };
#if defined(__APPLE__)
    candidates.push_back(runnerDir / "../Resources/guest.bin");
    candidates.push_back(runnerDir / "../Resources/guest.js");
    candidates.push_back(runnerDir / "../Resources/modules/guest.bin");
    candidates.push_back(runnerDir / "../Resources/modules/guest.js");
#endif
    for (const auto& candidate : candidates) {
        std::error_code ec;
        if (!candidate.empty() && fs::is_regular_file(candidate, ec) && !ec) {
            if (!hasGuestAssetsDir(candidate)) return {};
            return canonicalizeIfPossible(candidate);
        }
    }
    return {};
}

Result<std::unique_ptr<SchedulerSupervisor>> SchedulerSupervisor::create(Options options) {
    options.schedulerPath = discoverScheduler(options.schedulerPath);
    if (options.schedulerPath.empty() || !isExecutableFile(options.schedulerPath)) {
        return Error{Errc::NotFound, "nodetool-scheduler executable not found", {}};
    }
    // T13-6 / ASTRA2-7: advertise triggers.v1 only when the complete trigger runtime
    // unit (validated absolute nodetool-graph-runner executable + guest bundle +
    // sibling <stem>.assets/ directory) is present.
    const fs::path resolvedRunner = discoverGraphRunner(options.graphRunner);
    if (resolvedRunner.empty() || !isExecutableFile(resolvedRunner)) {
        return Error{Errc::NotFound, "nodetool-graph-runner executable not found", {}};
    }
    const fs::path resolvedBundle = discoverGuestBundle(resolvedRunner);
    if (resolvedBundle.empty()) {
        return Error{Errc::NotFound,
                     "nodetool guest bundle (guest.js or guest.bin with sibling <stem>.assets/ directory) not found",
                     {}};
    }
    options.graphRunner = resolvedRunner;
    options.pythonWorkerUrl = trimAscii(options.pythonWorkerUrl);
    if (options.pythonWorkerUrl.empty()) {
        options.pythonWorkerUrl = firstEnvNonEmpty({"NODETOOL_PYTHON_WORKER_URL", "NODETOOL_WORKER_URL"});
    }
    options.pythonWorkerToken = trimAscii(options.pythonWorkerToken);
    if (options.pythonWorkerToken.empty()) {
        options.pythonWorkerToken = firstEnvNonEmpty({"NODETOOL_PYTHON_WORKER_TOKEN", "NODETOOL_WORKER_TOKEN"});
    }
    options.pythonWorkerCmd = trimAscii(options.pythonWorkerCmd);
    if (options.pythonWorkerCmd.empty()) {
        options.pythonWorkerCmd = firstEnvNonEmpty({"NODETOOL_PYTHON_BRIDGE_CMD"});
    }

    auto impl = std::make_unique<Impl>();
    impl->options = std::move(options);
#if !defined(_WIN32)
    if (::pipe(impl->wakePipe) != 0) {
        return Error{Errc::Internal, "failed to create scheduler supervisor wake pipe", {}};
    }
    if (!setNonBlockingChecked(impl->wakePipe[0]) || !setNonBlockingChecked(impl->wakePipe[1]) ||
        !setCloexecChecked(impl->wakePipe[0]) || !setCloexecChecked(impl->wakePipe[1])) {
        impl->closeWakeLocked();
        return Error{Errc::Internal, "failed to configure scheduler supervisor wake pipe", {}};
    }
#else
    impl->wakeEvent = CreateEventW(nullptr, TRUE, FALSE, nullptr);
    if (impl->wakeEvent == nullptr) {
        return Error{Errc::Internal, "failed to create scheduler supervisor wake event", {}};
    }
#endif
    {
        const std::lock_guard lock(impl->mutex);
        impl->thread = std::thread([ptr = impl.get()] { ptr->loop(); });
        impl->threadId = impl->thread.get_id();
    }
    return std::make_unique<SchedulerSupervisor>(std::move(impl));
}

SchedulerSupervisor::SchedulerSupervisor(std::unique_ptr<Impl> impl) : m_impl(std::move(impl)) {}

SchedulerSupervisor::~SchedulerSupervisor() {
    if (m_impl) {
        (void)shutdown(Clock::now() + std::chrono::seconds(5));
    }
}

void SchedulerSupervisor::startInitial() {
    if (!m_impl) return;
    const std::lock_guard lock(m_impl->mutex);
    if (m_impl->stopping) return;
    m_impl->startRequested = true;
    m_impl->initialStartRequested = true;
    m_impl->wakeLocked();
}

void SchedulerSupervisor::forwardRpc(std::string method, std::string userId, Json params,
                                     std::function<void(TriggerRpcOutcome)> done) {
    if (!m_impl) {
        done(TriggerRpcOutcome{WireError::make(ErrorCode::Unsupported, "trigger scheduler is unavailable"), Json::object()});
        return;
    }
    std::function<void(TriggerRpcOutcome)> rejectedDone;
    {
        const std::lock_guard lock(m_impl->mutex);
        if (m_impl->stopping) {
            rejectedDone = std::move(done);
        } else {
            const std::uint64_t id = m_impl->nextRpcId++;
            m_impl->pending.emplace(id, PendingRpc{id, std::move(method), std::move(userId), std::move(params), std::move(done), false});
            m_impl->sendOrder.push_back(id);
            m_impl->pendingCount.store(m_impl->pending.size(), std::memory_order_relaxed);
            m_impl->startRequested = true;
            m_impl->wakeLocked();
        }
    }
    if (rejectedDone) {
        rejectedDone(TriggerRpcOutcome{WireError::make(ErrorCode::ShuttingDown, "daemon is shutting down"), Json::object()});
    }
}

void SchedulerSupervisor::notify() {
    if (!m_impl) return;
    const std::lock_guard lock(m_impl->mutex);
    if (m_impl->stopping) return;
    m_impl->notifyRequested = true;
    m_impl->wakeLocked();
}

bool SchedulerSupervisor::hasActiveWork() const noexcept {
    if (!m_impl) return false;
    return m_impl->activeWork.load(std::memory_order_relaxed) ||
           m_impl->restartPending.load(std::memory_order_relaxed) ||
           m_impl->pendingCount.load(std::memory_order_relaxed) > 0;
}

std::int64_t SchedulerSupervisor::schedulerPid() const noexcept {
    return m_impl ? m_impl->currentPid.load(std::memory_order_relaxed) : 0;
}

void SchedulerSupervisor::beginDrain() {
    if (!m_impl) return;
    m_impl->shutdownRequest(Clock::now() + std::chrono::seconds(5));
}

ShutdownStatus SchedulerSupervisor::shutdown(Clock::time_point deadline) {
    if (!m_impl) return ShutdownStatus::Complete;
    // ASTRA-R3-CORE-6 & ASTRA-R4-CORE-6: serialize thread join via single-joiner election so
    // concurrent shutdown() callers never concurrently access m_impl->thread or close wake
    // handles, and detect reentrant calls from callbacks running on Impl::thread before join
    // election so the supervisor thread never waits for or joins itself.
    std::thread toJoin;
    {
        std::unique_lock lock(m_impl->mutex);
        m_impl->stopping = true;
        if (m_impl->shutdownDeadline == Clock::time_point{} || deadline < m_impl->shutdownDeadline) {
            m_impl->shutdownDeadline = deadline;
        }
        m_impl->wakeLocked();
        if (m_impl->threadJoined) {
            return ShutdownStatus::Complete;
        }
        if (m_impl->threadId != std::thread::id{} && std::this_thread::get_id() == m_impl->threadId) {
            return ShutdownStatus::TimedOut;
        }
        if (!m_impl->threadJoining) {
            m_impl->threadJoining = true;
            toJoin = std::move(m_impl->thread);
        } else {
            const bool joined = m_impl->shutdownCv.wait_until(lock, deadline, [this] { return m_impl->threadJoined; });
            return joined ? ShutdownStatus::Complete : ShutdownStatus::TimedOut;
        }
    }
    if (toJoin.joinable()) {
        toJoin.join();
    }
    {
        const std::lock_guard lock(m_impl->mutex);
        m_impl->closeWakeLocked();
        m_impl->threadJoined = true;
    }
    m_impl->shutdownCv.notify_all();
    return ShutdownStatus::Complete;
}

} // namespace nodetool::daemon::server
