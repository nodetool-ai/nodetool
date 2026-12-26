// NodeToolVstHost — hosts VST3/AU instruments and effects for NodeTool's timeline in a separate
// process, so a plug-in crash never takes down the editor.
//
// Requests arrive on stdin and replies leave on stdout, one JSON object per
// line. A request carries an "id" that its reply repeats:
//
//   {"id":1,"cmd":"hello"}                     -> {"id":1,"ok":true,"protocol":1,"version":"..."}
//   {"id":2,"cmd":"scan","dirs":[...],"includeEffects":true}
//                                              -> {"id":2,"ok":true,"plugins":[{uid,name,vendor,version,path,format,isInstrument}]}
//   {"id":3,"cmd":"render","instance":"t1","path":P,"uid":U,"state":B64|null,
//    "sampleRate":48000,"frames":N,"events":[{pitch,velocity,startFrame,gateOffFrame}],
//    "out":"/tmp/x.f32"}                       -> {"id":3,"ok":true,"channels":2,"frames":N}
//      (out holds planar float32 LE: every left frame, then every right frame)
//   {"id":8,"cmd":"process","instance":"fx1","path":P,"uid":U,"state":B64|null,
//    "sampleRate":48000,"frames":N,"in":"/tmp/in.f32","out":"/tmp/out.f32"}
//                                              -> {"id":8,"ok":true,"channels":2,"frames":N}
//      (in and out hold planar float32 LE: every left frame, then every right frame)
//   {"id":4,"cmd":"openEditor","instance":"t1","path":P,"uid":U,"state":B64,"title":T}
//                                              -> {"id":4,"ok":true,"hasEditor":true}
//   {"id":5,"cmd":"closeEditor","instance":"t1"} / {"id":6,"cmd":"dispose","instance":"t1"}
//   {"id":7,"cmd":"getState","instance":"t1"}  -> {"id":7,"ok":true,"state":B64}
//   listPresets / selectPreset / getParameters / setParameters also take instance, path, uid and state.
//   listPresets -> {presets:[{index,name}],currentPresetIndex}
//   selectPreset takes presetIndex or presetName -> {preset:{index,name},state:B64}
//   getParameters (optional includeMidiCc:bool) -> {parameters:[{id,index,name,label,value,displayValue,defaultValue,...}]}
//   setParameters takes changes:[{id|index,value|displayValue}] (optional includeMidiCc, includeParameters)
//                 -> {parameters:[...],state:B64}
//   {"id":9,"cmd":"snapshotEditor","instance":"t1","path":P,"uid":U,"out":"/tmp/ui.png","scale":2}
//                                              -> {"id":9,"ok":true,"width":W,"height":H}
//   {"id":10,"cmd":"recordEditor","instance":"t1","path":P,"uid":U,"sampleRate":48000,"fps":30,
//    "events":[{pitch,velocity,startFrame,gateOffFrame}],"fromFrame":A,"toFrame":B,
//    "outDir":"/tmp/frames","scale":1}       -> {"id":10,"ok":true,"frames":N}
//      Steps the plug-in offline through the events, one video frame of audio at a time from
//      frame 0, lets the editor's timers run, and writes <outDir>/frame_<videoFrame>.png for
//      every video frame whose audio starts in [fromFrame, toFrame). The editor is painted
//      off-screen, so no screen-recording permission is needed.
//   {"cmd":"quit"}
//
// Failures reply {"id":n,"ok":false,"error":"..."}. Unrequested events:
//   {"event":"state","instance":"t1","state":B64}         the editor changed the sound
//   {"event":"editorClosed","instance":"t1","state":B64}  the user closed the window
//
// While an instance's editor is open the window is the source of truth: a
// render's "state" is not applied over it, so a render cannot undo a tweak the
// caller has not heard about yet. Explicit setState requests restore document
// history even with an editor open. joinLiveState verifies a prior live load,
// restores any mismatch, and advances the editor generation without reloading
// an already matching state.
#include <juce_audio_processors/juce_audio_processors.h>
#include <juce_gui_basics/juce_gui_basics.h>
#include <algorithm>
#include <array>
#include <atomic>
#include <chrono>
#include <cmath>
#include <condition_variable>
#include <csignal>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <deque>
#include <functional>
#include <iostream>
#include <limits>
#include <map>
#include <memory>
#include <mutex>
#include <optional>
#include <string>
#include <string_view>
#include <thread>
#include <vector>
#include "DenormalGuard.h"
#include "RenderPool.h"
#include "VstHost.h"
#include "VstShmProtocol.h"
#if JUCE_MAC
#include "NativeSnapshot.h"
#endif
#if JUCE_WINDOWS
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#else
#include <cerrno>
#include <fcntl.h>
#include <poll.h>
#include <sys/mman.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/un.h>
#include <sys/wait.h>
#include <unistd.h>
#endif
#if JUCE_MAC
#include "MacApplication.h"
#include <mach/mach.h>
#include <mach/mach_time.h>
#include <mach/thread_policy.h>
#include <pthread.h>
#include <pthread/qos.h>
#elif !JUCE_WINDOWS
#include <pthread.h>
#include <sched.h>
#endif

using namespace juce;
using namespace vsthost;

namespace {

constexpr int PROTOCOL = 1;
constexpr const char* SCAN_RESULT_PREFIX = "NT_VST_SCAN_RESULT:";
constexpr std::size_t kMaxStdinLineBytes = std::size_t{16} * 1024 * 1024;
constexpr std::size_t kStdinShrinkThresholdBytes = std::size_t{64} * 1024;
constexpr std::size_t kMaxStdoutQueueMessages = 4096u;
constexpr std::size_t kMaxStdoutQueueBytes = std::size_t{16} * 1024 * 1024;
constexpr int kStdoutShutdownDrainTimeoutMs = 250;
constexpr int kFallbackPollTimeoutMs = 25;
#if JUCE_WINDOWS
constexpr int kWinCancelRetryIntervalMs = 5;
constexpr int kStdoutShutdownCancelTimeoutMs = 500;
constexpr int kStdinShutdownCancelTimeoutMs = 500;
#else
constexpr int kScanTermGraceMs = 50;
#endif
constexpr std::size_t kMaxScanOutputBytes = std::size_t{16} * 1024 * 1024;
constexpr std::size_t kMaxScanDrainBytesPerTurn = std::size_t{256} * 1024;
constexpr int kMaxScanDrainMsPerTurn = 10;
constexpr int kScanPostExitDrainMs = 100;
constexpr int kScanKillReapTimeoutMs = 1500;
constexpr int kScanReaperPollIntervalMs = 50;
constexpr int kScanReaperShutdownWaitMs = 500;
constexpr double kDefaultScanTimeoutMs = 180000.0;

// JUCE var retains the DynamicObject and releases it when the last var copy dies.
var object() { return var(std::make_unique<DynamicObject>().release()); }

double configuredScanTimeoutMs() {
    const String raw = SystemStats::getEnvironmentVariable("NT_VST_SCAN_TIMEOUT_MS", {});
    if (raw.isEmpty()) return kDefaultScanTimeoutMs;
    const double parsed = raw.getDoubleValue();
    if (!std::isfinite(parsed) || parsed <= 0.0) return kDefaultScanTimeoutMs;
    return std::clamp(parsed, 200.0, kDefaultScanTimeoutMs);
}

bool parseValidatedFrameCount(const var& framesVar, juce::int64& outFrames,
                              const char* kindLabel, String& error) {
    outFrames = 0;
    if (!framesVar.isInt() && !framesVar.isInt64() && !framesVar.isDouble()) {
        error = "Invalid frame count";
        return false;
    }
    const double framesDouble = static_cast<double>(framesVar);
    if (!std::isfinite(framesDouble) || std::floor(framesDouble) != framesDouble) {
        error = "Invalid frame count";
        return false;
    }
    if (framesDouble < 0.0) {
        error = "Invalid frame count";
        return false;
    }
    if (framesDouble > static_cast<double>(std::numeric_limits<int>::max())) {
        error = String(kindLabel) + " is longer than 30 minutes";
        return false;
    }
    outFrames = static_cast<juce::int64>(framesDouble);
    return true;
}

#if JUCE_WINDOWS
// Move-only RAII owner for a Win32 HANDLE.
// Thread affinity: single-owner unless externally synchronized by a mutex.
class ScopedWinHandle {
public:
    ScopedWinHandle() = default;
    explicit ScopedWinHandle(HANDLE h) noexcept : handle_(h) {}
    ~ScopedWinHandle() { reset(); }
    ScopedWinHandle(const ScopedWinHandle&) = delete;
    ScopedWinHandle& operator=(const ScopedWinHandle&) = delete;
    ScopedWinHandle(ScopedWinHandle&& o) noexcept : handle_(o.handle_) { o.handle_ = nullptr; }
    ScopedWinHandle& operator=(ScopedWinHandle&& o) noexcept {
        if (this != &o) {
            reset();
            handle_ = o.handle_;
            o.handle_ = nullptr;
        }
        return *this;
    }
    [[nodiscard]] HANDLE get() const noexcept { return handle_; }
    [[nodiscard]] bool valid() const noexcept {
        return handle_ != nullptr && handle_ != INVALID_HANDLE_VALUE;
    }
    void reset(HANDLE h = nullptr) noexcept {
        if (valid()) {
            ::CloseHandle(handle_);
        }
        handle_ = h;
    }
private:
    HANDLE handle_ = nullptr;
};

std::wstring quoteWindowsArg(const std::wstring& arg) {
    if (!arg.empty() && arg.find_first_of(L" \t\n\v\"") == std::wstring::npos) {
        return arg;
    }
    std::wstring out;
    out.push_back(L'"');
    for (std::size_t i = 0; i < arg.size(); ++i) {
        std::size_t backslashes = 0;
        while (i < arg.size() && arg[i] == L'\\') {
            ++backslashes;
            ++i;
        }
        if (i == arg.size()) {
            out.append(backslashes * 2u, L'\\');
            break;
        }
        if (arg[i] == L'"') {
            out.append(backslashes * 2u + 1u, L'\\');
            out.push_back(L'"');
        } else {
            out.append(backslashes, L'\\');
            out.push_back(arg[i]);
        }
    }
    out.push_back(L'"');
    return out;
}
#else
// Move-only RAII owner for a POSIX file descriptor.
// Thread affinity: single-owner unless externally synchronized by a mutex.
class ScopedFd {
public:
    ScopedFd() = default;
    explicit ScopedFd(int fd) : fd_(fd) {}
    ~ScopedFd() { reset(); }
    ScopedFd(const ScopedFd&) = delete;
    ScopedFd& operator=(const ScopedFd&) = delete;
    ScopedFd(ScopedFd&& o) noexcept : fd_(o.fd_) { o.fd_ = -1; }
    ScopedFd& operator=(ScopedFd&& o) noexcept {
        if (this != &o) { reset(); fd_ = o.fd_; o.fd_ = -1; }
        return *this;
    }
    [[nodiscard]] int get() const noexcept { return fd_; }
    [[nodiscard]] bool valid() const noexcept { return fd_ >= 0; }
    void reset(int fd = -1) noexcept {
        if (fd_ >= 0) ::close(fd_);
        fd_ = fd;
    }
private:
    int fd_ = -1;
};

bool hasAnyPollFlag(short revents, unsigned mask) noexcept {
    return (static_cast<unsigned>(revents) & mask) != 0u;
}

constexpr unsigned kPollErrorMask =
    static_cast<unsigned>(POLLERR) | static_cast<unsigned>(POLLHUP) | static_cast<unsigned>(POLLNVAL);
constexpr unsigned kPollReadMask = static_cast<unsigned>(POLLIN) | kPollErrorMask;

bool setFdFlag(int fd, int getCmd, int setCmd, unsigned flag) noexcept {
    const int current = ::fcntl(fd, getCmd, 0);
    if (current < 0) return false;
    const int updated = static_cast<int>(static_cast<unsigned>(current) | flag);
    return ::fcntl(fd, setCmd, updated) == 0;
}

// Transactional wake-pipe setup: validates pipe() + FD_CLOEXEC + O_NONBLOCK on both ends
// and closes both descriptors on any failure (ASTRA-R3-OTH-30).
bool createWakePipe(ScopedFd& readEnd, ScopedFd& writeEnd) noexcept {
    readEnd.reset();
    writeEnd.reset();
    int fds[2]{-1, -1};
    if (::pipe(fds) != 0) return false;
    ScopedFd r(fds[0]);
    ScopedFd w(fds[1]);
    for (const int fd : {r.get(), w.get()}) {
        if (!setFdFlag(fd, F_GETFD, F_SETFD, static_cast<unsigned>(FD_CLOEXEC)) ||
            !setFdFlag(fd, F_GETFL, F_SETFL, static_cast<unsigned>(O_NONBLOCK))) {
            return false;
        }
    }
    readEnd = std::move(r);
    writeEnd = std::move(w);
    return true;
}

void signalWakePipe(const ScopedFd& writeEnd) noexcept {
    if (!writeEnd.valid()) return;
    const char byte = 1;
    ssize_t r = 0;
    do {
        r = ::write(writeEnd.get(), &byte, 1);
    } while (r < 0 && errno == EINTR);
}

void drainWakePipe(const ScopedFd& readEnd) noexcept {
    if (!readEnd.valid()) return;
    std::array<char, 64> buf{};
    for (;;) {
        const ssize_t r = ::read(readEnd.get(), buf.data(), buf.size());
        if (r <= 0) {
            if (r < 0 && errno == EINTR) continue;
            break;
        }
    }
}
#endif

// Thread-safe bounded stdout writer with dedicated writer thread and write-error detection.
// Thread affinity: send()/reply()/fail()/event()/latencyEvent() may be called from any thread
// (message thread, RenderPool workers, StdinReader); synchronized by `State::mutex` and `State::cv`.
// `writer_` is the sole writer to stdout; start() and shutdown() run on the main thread.
class StdoutWriter {
public:
    StdoutWriter() = default;
    ~StdoutWriter() { (void)shutdown(); }
    StdoutWriter(const StdoutWriter&) = delete;
    StdoutWriter& operator=(const StdoutWriter&) = delete;
    StdoutWriter(StdoutWriter&&) = delete;
    StdoutWriter& operator=(StdoutWriter&&) = delete;

    void setOnError(std::function<void()> callback) {
        std::lock_guard<std::mutex> lock(state_->mutex);
        state_->onError = std::move(callback);
    }

    // Transactionally validates and configures stdout cancellation/non-blocking resources before
    // accepting any writes (ASTRA-R4-OTH-14, ASTRA-R4-OTH-16). Returns false on setup failure.
    [[nodiscard]] bool start() {
        {
            std::lock_guard<std::mutex> lock(state_->mutex);
            if (started_) return true;
        }
#if !JUCE_WINDOWS
        struct stat st{};
        if (::fstat(STDOUT_FILENO, &st) != 0) {
            return false;
        }
        int origFlags = 0;
        bool modifiedFlags = false;
        if (S_ISFIFO(st.st_mode) || S_ISSOCK(st.st_mode)) {
            const int flags = ::fcntl(STDOUT_FILENO, F_GETFL, 0);
            if (flags < 0) {
                return false;
            }
            if ((static_cast<unsigned>(flags) & static_cast<unsigned>(O_NONBLOCK)) == 0u) {
                const int nonBlocking = static_cast<int>(
                    static_cast<unsigned>(flags) | static_cast<unsigned>(O_NONBLOCK));
                if (::fcntl(STDOUT_FILENO, F_SETFL, nonBlocking) != 0) {
                    return false;
                }
                const int verified = ::fcntl(STDOUT_FILENO, F_GETFL, 0);
                if (verified < 0 ||
                    (static_cast<unsigned>(verified) & static_cast<unsigned>(O_NONBLOCK)) == 0u) {
                    (void)::fcntl(STDOUT_FILENO, F_SETFL, flags);
                    return false;
                }
                origFlags = flags;
                modifiedFlags = true;
            }
        } else if (!S_ISREG(st.st_mode) && !S_ISCHR(st.st_mode)) {
            return false;
        }

        {
            std::lock_guard<std::mutex> wakeLock(state_->wakeMutex);
            (void)createWakePipe(state_->wakeRead, state_->wakeWrite);
        }
        try {
            std::shared_ptr<State> workerState = state_;
            writer_ = std::thread([state = std::move(workerState)] { run(state); });
        } catch (...) {
            if (modifiedFlags) {
                (void)::fcntl(STDOUT_FILENO, F_SETFL, origFlags);
            }
            state_->wakeRead.reset();
            std::lock_guard<std::mutex> wakeLock(state_->wakeMutex);
            state_->wakeWrite.reset();
            return false;
        }
        origStdoutFlags_ = origFlags;
        modifiedStdoutFlags_ = modifiedFlags;
        {
            std::lock_guard<std::mutex> lock(state_->mutex);
            started_ = true;
            state_->accepting = true;
        }
        return true;
#else
        HANDLE stdoutHandle = ::GetStdHandle(STD_OUTPUT_HANDLE);
        if (stdoutHandle == nullptr || stdoutHandle == INVALID_HANDLE_VALUE) {
            return false;
        }
        {
            std::lock_guard<std::mutex> winLock(state_->winMutex);
            state_->winInitDone = false;
            state_->winInitOk = false;
            state_->winExited = false;
            state_->winInWrite = false;
            state_->winThreadHandle.reset();
            state_->winStdoutHandle = stdoutHandle;
            state_->winCancelRequested.store(false, std::memory_order_release);
        }
        try {
            std::shared_ptr<State> workerState = state_;
            writer_ = std::thread([state = std::move(workerState)] { run(state); });
        } catch (...) {
            return false;
        }
        bool initOk = false;
        {
            std::unique_lock<std::mutex> winLock(state_->winMutex);
            state_->winCv.wait(winLock, [&] { return state_->winInitDone; });
            initOk = state_->winInitOk;
        }
        if (!initOk) {
            if (writer_.joinable()) {
                writer_.join();
            }
            return false;
        }
        {
            std::lock_guard<std::mutex> lock(state_->mutex);
            started_ = true;
            state_->accepting = true;
        }
        return true;
#endif
    }

    // Returns true when `writer_` exited and joined cleanly. On Windows, if cancellation fails to
    // unblock a stuck WriteFile() within `drainDeadline + kStdoutShutdownCancelTimeoutMs`, detaches
    // `writer_` (retaining `std::shared_ptr<State>` and its stack payload buffer with `onError`
    // suppressed) and returns false so main() exits via std::_Exit(1) (ASTRA-R4-OTH-14).
    [[nodiscard]] bool shutdown() noexcept {
        std::thread toJoin;
        std::chrono::steady_clock::time_point drainDeadline{};
        {
            std::lock_guard<std::mutex> lock(state_->mutex);
            state_->onError = {};
            if (!started_) return true;
            started_ = false;
            state_->accepting = false;
            drainDeadline = std::chrono::steady_clock::now() +
                            std::chrono::milliseconds(kStdoutShutdownDrainTimeoutMs);
            state_->shutdownDeadline = drainDeadline;
            state_->hasShutdownDeadline = true;
            state_->stopping.store(true, std::memory_order_release);
            toJoin = std::move(writer_);
        }
        state_->cv.notify_all();
#if JUCE_WINDOWS
        bool exited = false;
        {
            std::unique_lock<std::mutex> winLock(state_->winMutex);
            if (!state_->winExited && !state_->failed.load(std::memory_order_acquire)) {
                (void)state_->winCv.wait_until(winLock, drainDeadline, [&] { return state_->winExited; });
            }
            if (!state_->winExited) {
                state_->winCancelRequested.store(true, std::memory_order_release);
                const auto terminalDeadline = std::chrono::steady_clock::now() +
                                              std::chrono::milliseconds(kStdoutShutdownCancelTimeoutMs);
                while (!state_->winExited) {
                    const auto now = std::chrono::steady_clock::now();
                    if (now >= terminalDeadline) {
                        break;
                    }
                    if (state_->winInWrite && state_->winThreadHandle.valid()) {
                        (void)::CancelSynchronousIo(state_->winThreadHandle.get());
                        if (state_->winStdoutHandle != nullptr &&
                            state_->winStdoutHandle != INVALID_HANDLE_VALUE) {
                            (void)::CancelIoEx(state_->winStdoutHandle, nullptr);
                        }
                    }
                    const auto rem = std::chrono::duration_cast<std::chrono::milliseconds>(terminalDeadline - now);
                    const auto waitStep = std::min(rem, std::chrono::milliseconds(kWinCancelRetryIntervalMs));
                    (void)state_->winCv.wait_for(
                        winLock, std::max(waitStep, std::chrono::milliseconds(1)),
                        [&] { return state_->winExited; });
                }
            }
            exited = state_->winExited;
        }
        if (exited) {
            if (toJoin.joinable()) {
                toJoin.join();
            }
            return true;
        }
        // Hard terminal timeout expired: suppress error callbacks (already cleared above),
        // detach the writer thread (which retains `shared_ptr<State>` and its stack payload buffer),
        // and signal main() to terminate via std::_Exit(1).
        state_->failed.store(true, std::memory_order_release);
        if (toJoin.joinable()) {
            toJoin.detach();
        }
        return false;
#else
        signalWake(state_);
        if (toJoin.joinable()) {
            toJoin.join();
        }
        if (modifiedStdoutFlags_) {
            (void)::fcntl(STDOUT_FILENO, F_SETFL, origStdoutFlags_);
            modifiedStdoutFlags_ = false;
        }
        state_->wakeRead.reset();
        {
            std::lock_guard<std::mutex> wakeLock(state_->wakeMutex);
            state_->wakeWrite.reset();
        }
        return true;
#endif
    }

    bool send(const var& message) {
        const String serialized = JSON::toString(message, true);
        std::string payload = serialized.toStdString();
        payload.push_back('\n');
        return enqueue(std::move(payload));
    }

    void reply(const var& id, var body) {
        body.getDynamicObject()->setProperty("id", id);
        body.getDynamicObject()->setProperty("ok", true);
        (void)send(body);
    }

    void fail(const var& id, const String& error) {
        auto body = object();
        body.getDynamicObject()->setProperty("id", id);
        body.getDynamicObject()->setProperty("ok", false);
        body.getDynamicObject()->setProperty("error", error);
        (void)send(body);
    }

    void event(const String& name, const String& instance, const String& state, const var& generation) {
        auto body = object();
        body.getDynamicObject()->setProperty("event", name);
        body.getDynamicObject()->setProperty("generation", generation);
        body.getDynamicObject()->setProperty("instance", instance);
        body.getDynamicObject()->setProperty("state", state);
        (void)send(body);
    }

    void latencyEvent(const String& instance, int latencySamples, std::uint64_t latencyGeneration) {
        auto body = object();
        body.getDynamicObject()->setProperty("event", "latencyChanged");
        body.getDynamicObject()->setProperty("instance", instance);
        body.getDynamicObject()->setProperty("latencySamples", std::clamp(latencySamples, 0, kShmMaxLatencySamples));
        body.getDynamicObject()->setProperty("latencyGeneration", static_cast<juce::int64>(latencyGeneration));
        (void)send(body);
    }

    [[nodiscard]] bool hasFailed() const noexcept {
        return state_->failed.load(std::memory_order_acquire);
    }

private:
    // Synchronized state shared between StdoutWriter and its dedicated writer thread.
    // Thread affinity: `mutex` guards queue/queuedBytes/onError/accepting/hasShutdownDeadline/
    // shutdownDeadline; `wakeMutex` (POSIX) guards `wakeWrite`; `winMutex` (Windows) guards cancel
    // handles and startup/exit flags; `wakeRead` is touched only by start(), writer_, and shutdown()
    // strictly after writer_.join().
    // Shared via std::shared_ptr so `writer_` never captures raw `this` (Rules 1 and 12) and
    // retains handles/state if detached on Windows terminal timeout.
    struct State {
        std::mutex mutex;
        std::condition_variable cv;
        std::deque<std::string> queue;
        std::size_t queuedBytes = 0;
        std::function<void()> onError;
        bool accepting = false;
        bool hasShutdownDeadline = false;
        std::chrono::steady_clock::time_point shutdownDeadline{};
        std::atomic<bool> stopping{false};
        std::atomic<bool> failed{false};
#if JUCE_WINDOWS
        std::mutex winMutex;
        std::condition_variable winCv;
        ScopedWinHandle winThreadHandle;
        HANDLE winStdoutHandle = INVALID_HANDLE_VALUE;  // Non-owning process stdout handle.
        bool winInitDone = false;
        bool winInitOk = false;
        bool winInWrite = false;
        bool winExited = false;
        std::atomic<bool> winCancelRequested{false};
#else
        std::mutex wakeMutex;
        ScopedFd wakeRead;
        ScopedFd wakeWrite;
#endif
    };

#if !JUCE_WINDOWS
    static void signalWake(const std::shared_ptr<State>& state) noexcept {
        std::lock_guard<std::mutex> wakeLock(state->wakeMutex);
        signalWakePipe(state->wakeWrite);
    }
#endif

    static void refreshShutdownDeadline(const std::shared_ptr<State>& state,
                                        std::optional<std::chrono::steady_clock::time_point>& cachedDeadline) noexcept {
        if (cachedDeadline.has_value() || !state->stopping.load(std::memory_order_acquire)) {
            return;
        }
        std::lock_guard<std::mutex> lock(state->mutex);
        if (state->hasShutdownDeadline) {
            cachedDeadline = state->shutdownDeadline;
        }
    }

    bool enqueue(std::string payload) {
        std::function<void()> errorCb;
        {
            std::lock_guard<std::mutex> lock(state_->mutex);
            if (!state_->accepting ||
                state_->failed.load(std::memory_order_acquire) ||
                state_->stopping.load(std::memory_order_acquire)) {
                return false;
            }
            if (state_->queue.size() >= kMaxStdoutQueueMessages ||
                state_->queuedBytes + payload.size() > kMaxStdoutQueueBytes) {
                state_->failed.store(true, std::memory_order_release);
                errorCb = std::move(state_->onError);
                state_->queue.clear();
                state_->queuedBytes = 0;
            } else {
                state_->queuedBytes += payload.size();
                state_->queue.push_back(std::move(payload));
                state_->cv.notify_one();
                return true;
            }
        }
        state_->cv.notify_all();
#if !JUCE_WINDOWS
        signalWake(state_);
#endif
        if (errorCb) {
            try {
                errorCb();
            } catch (const std::exception& e) {
                (void)std::fprintf(stderr, "NodeToolVstHost: stdout onError callback threw: %s\n", e.what());
            } catch (...) {
                (void)std::fputs("NodeToolVstHost: stdout onError callback threw unknown exception\n", stderr);
            }
        }
        return false;
    }

    static void triggerFailure(const std::shared_ptr<State>& state) noexcept {
        std::function<void()> errorCb;
        {
            std::lock_guard<std::mutex> lock(state->mutex);
            state->failed.store(true, std::memory_order_release);
            state->queue.clear();
            state->queuedBytes = 0;
            errorCb = std::move(state->onError);
        }
        if (errorCb) {
            try {
                errorCb();
            } catch (const std::exception& e) {
                (void)std::fprintf(stderr, "NodeToolVstHost: stdout onError callback threw: %s\n", e.what());
            } catch (...) {
                (void)std::fputs("NodeToolVstHost: stdout onError callback threw unknown exception\n", stderr);
            }
        }
    }

    static bool writePayload(const std::shared_ptr<State>& state, const std::string& payload,
                             std::optional<std::chrono::steady_clock::time_point>& cachedDeadline) noexcept {
#if JUCE_WINDOWS
        if (payload.empty()) return true;
        HANDLE stdoutHandle = INVALID_HANDLE_VALUE;
        {
            std::lock_guard<std::mutex> winLock(state->winMutex);
            stdoutHandle = state->winStdoutHandle;
        }
        if (stdoutHandle == INVALID_HANDLE_VALUE || stdoutHandle == nullptr) {
            return false;
        }
        const char* data = payload.data();
        std::size_t remaining = payload.size();
        constexpr DWORD kWinWriteChunkBytes = 4096u;
        while (remaining > 0) {
            if (state->failed.load(std::memory_order_acquire) ||
                state->winCancelRequested.load(std::memory_order_acquire)) {
                return false;
            }
            refreshShutdownDeadline(state, cachedDeadline);
            if (cachedDeadline.has_value() && std::chrono::steady_clock::now() >= *cachedDeadline) {
                return false;
            }
            const DWORD chunkBytes = static_cast<DWORD>(
                std::min<std::size_t>(remaining, static_cast<std::size_t>(kWinWriteChunkBytes)));
            {
                std::lock_guard<std::mutex> winLock(state->winMutex);
                if (state->winCancelRequested.load(std::memory_order_acquire)) {
                    return false;
                }
                state->winInWrite = true;
            }
            DWORD written = 0;
            const BOOL ok = ::WriteFile(stdoutHandle, data, chunkBytes, &written, nullptr);
            {
                std::lock_guard<std::mutex> winLock(state->winMutex);
                state->winInWrite = false;
            }
            if (!ok || written == 0) {
                return false;
            }
            data += written;
            remaining -= static_cast<std::size_t>(written);
        }
        return true;
#else
        const char* data = payload.data();
        std::size_t remaining = payload.size();
        bool wakeUsable = state->wakeRead.valid();
        const auto waitForWritable = [&]() noexcept -> bool {
            for (;;) {
                if (state->failed.load(std::memory_order_acquire)) {
                    return false;
                }
                refreshShutdownDeadline(state, cachedDeadline);
                int timeoutMs = wakeUsable ? -1 : kFallbackPollTimeoutMs;
                if (cachedDeadline.has_value()) {
                    const auto now = std::chrono::steady_clock::now();
                    if (now >= *cachedDeadline) {
                        return false;
                    }
                    const auto remMs = std::chrono::duration_cast<std::chrono::milliseconds>(
                                           *cachedDeadline - now)
                                           .count();
                    const long long bounded = std::max<long long>(1, remMs);
                    timeoutMs = wakeUsable
                        ? static_cast<int>(bounded)
                        : static_cast<int>(std::min<long long>(bounded, kFallbackPollTimeoutMs));
                }
                pollfd pfds[2]{};
                pfds[0].fd = STDOUT_FILENO;
                pfds[0].events = POLLOUT;
                pfds[1].fd = state->wakeRead.get();
                pfds[1].events = POLLIN;
                const nfds_t nfds = (!cachedDeadline.has_value() && wakeUsable) ? 2u : 1u;
                const int ready = ::poll(pfds, nfds, timeoutMs);
                if (ready < 0) {
                    if (errno == EINTR) continue;
                    return false;
                }
                if (ready == 0) {
                    refreshShutdownDeadline(state, cachedDeadline);
                    if (cachedDeadline.has_value() && std::chrono::steady_clock::now() >= *cachedDeadline) {
                        return false;
                    }
                    continue;
                }
                if (hasAnyPollFlag(pfds[0].revents, kPollErrorMask)) {
                    return false;
                }
                if (nfds == 2u) {
                    if (hasAnyPollFlag(pfds[1].revents, static_cast<unsigned>(POLLIN))) {
                        drainWakePipe(state->wakeRead);
                    }
                    if (hasAnyPollFlag(pfds[1].revents, kPollErrorMask)) {
                        wakeUsable = false;
                    }
                }
                if (hasAnyPollFlag(pfds[0].revents, static_cast<unsigned>(POLLOUT))) {
                    return true;
                }
            }
        };

        while (remaining > 0) {
            if (state->failed.load(std::memory_order_acquire)) {
                return false;
            }
            refreshShutdownDeadline(state, cachedDeadline);
            if (cachedDeadline.has_value() && std::chrono::steady_clock::now() >= *cachedDeadline) {
                return false;
            }
            // Pipes and sockets are guaranteed O_NONBLOCK by start() (ASTRA-R4-OTH-16).
            const ssize_t n = ::write(STDOUT_FILENO, data, remaining);
            if (n > 0) {
                data += n;
                remaining -= static_cast<std::size_t>(n);
                continue;
            }
            if (n < 0 && errno == EINTR) {
                continue;
            }
            if (n < 0 && (errno == EAGAIN || errno == EWOULDBLOCK)) {
                if (!waitForWritable()) {
                    return false;
                }
                continue;
            }
            return false;
        }
        return true;
#endif
    }

    static void run(const std::shared_ptr<State>& state) noexcept {
#if JUCE_WINDOWS
        // Stack-only RAII guard on writer_ thread ensuring winInitDone/winExited are published
        // and the duplicated thread handle is closed outside winMutex.
        struct WinExitGuard {
            std::shared_ptr<State> st;
            ~WinExitGuard() noexcept {
                ScopedWinHandle toClose;
                {
                    std::lock_guard<std::mutex> lk(st->winMutex);
                    st->winInitDone = true;
                    st->winInWrite = false;
                    st->winExited = true;
                    toClose = std::move(st->winThreadHandle);
                }
                st->winCv.notify_all();
            }
            WinExitGuard(const WinExitGuard&) = delete;
            WinExitGuard& operator=(const WinExitGuard&) = delete;
        } exitGuard{state};
#endif
        try {
#if JUCE_WINDOWS
            HANDLE dupThread = nullptr;
            if (!::DuplicateHandle(::GetCurrentProcess(), ::GetCurrentThread(),
                                   ::GetCurrentProcess(), &dupThread, 0, FALSE, DUPLICATE_SAME_ACCESS)) {
                {
                    std::lock_guard<std::mutex> lk(state->winMutex);
                    state->winInitOk = false;
                    state->winInitDone = true;
                }
                state->winCv.notify_all();
                return;
            }
            {
                std::lock_guard<std::mutex> lk(state->winMutex);
                state->winThreadHandle.reset(dupThread);
                state->winInitOk = true;
                state->winInitDone = true;
            }
            state->winCv.notify_all();
#endif
            // One shared shutdown deadline across all queued payloads and write chunks (ASTRA-R4-OTH-16).
            std::optional<std::chrono::steady_clock::time_point> cachedDeadline;
            for (;;) {
                std::string next;
                {
                    std::unique_lock<std::mutex> lock(state->mutex);
                    state->cv.wait(lock, [&state] {
                        return !state->queue.empty() ||
                               state->stopping.load(std::memory_order_acquire) ||
                               state->failed.load(std::memory_order_acquire);
                    });
                    if (state->failed.load(std::memory_order_acquire)) break;
                    if (!cachedDeadline.has_value() && state->hasShutdownDeadline) {
                        cachedDeadline = state->shutdownDeadline;
                    }
                    if (cachedDeadline.has_value() && std::chrono::steady_clock::now() >= *cachedDeadline) {
                        state->queue.clear();
                        state->queuedBytes = 0;
                        break;
                    }
                    if (state->queue.empty()) {
                        if (state->stopping.load(std::memory_order_acquire)) break;
                        continue;
                    }
                    next = std::move(state->queue.front());
                    state->queue.pop_front();
                    state->queuedBytes -= next.size();
                }
                if (!writePayload(state, next, cachedDeadline)) {
                    triggerFailure(state);
                    break;
                }
            }
        } catch (const std::exception& e) {
            (void)std::fprintf(stderr, "NodeToolVstHost: unhandled stdout writer exception: %s\n", e.what());
            triggerFailure(state);
        } catch (...) {
            (void)std::fputs("NodeToolVstHost: unhandled unknown stdout writer exception\n", stderr);
            triggerFailure(state);
        }
    }

    // Shared between StdoutWriter and `writer_` thread (Rules 1 and 12).
    std::shared_ptr<State> state_ = std::make_shared<State>();
    bool started_ = false;
    std::thread writer_;
#if !JUCE_WINDOWS
    int origStdoutFlags_ = 0;
    bool modifiedStdoutFlags_ = false;
#endif
};

// Extracts a leading `"id"` field from a JSON object prefix before discarding an oversized line,
// so JSON-RPC callers receive a matching error reply instead of waiting for a request timeout.
var extractLeadingRequestId(std::string_view prefix) {
    const std::size_t len = std::min<std::size_t>(prefix.size(), 512u);
    std::size_t i = 0;
    const auto skipWs = [&] {
        while (i < len && (prefix[i] == ' ' || prefix[i] == '\t' || prefix[i] == '\r' || prefix[i] == '\n')) ++i;
    };
    skipWs();
    if (i >= len || prefix[i] != '{') return var();
    ++i;
    // Scan top-level key/value prefix for `"id": <int|string>`.
    while (i < len) {
        skipWs();
        if (i >= len || prefix[i] != '"') return var();
        const std::size_t keyStart = ++i;
        while (i < len && prefix[i] != '"') {
            if (prefix[i] == '\\') return var();
            ++i;
        }
        if (i >= len) return var();
        const std::string_view key = prefix.substr(keyStart, i - keyStart);
        ++i;  // closing quote
        skipWs();
        if (i >= len || prefix[i] != ':') return var();
        ++i;
        skipWs();
        if (i >= len) return var();
        if (key == "id") {
            if (prefix[i] == '"') {
                const std::size_t valStart = ++i;
                while (i < len && prefix[i] != '"') {
                    if (prefix[i] == '\\' || static_cast<unsigned char>(prefix[i]) < 0x20u) return var();
                    ++i;
                }
                if (i >= len || i - valStart > 128u) return var();
                return var(String::fromUTF8(prefix.data() + valStart, static_cast<int>(i - valStart)));
            }
            const std::size_t numStart = i;
            if (prefix[i] == '-') ++i;
            const std::size_t digitsStart = i;
            while (i < len && prefix[i] >= '0' && prefix[i] <= '9') ++i;
            if (i == digitsStart || i >= len) return var();
            if (prefix[i] != ',' && prefix[i] != '}' && prefix[i] != ' ' && prefix[i] != '\t') return var();
            const std::string numStr(prefix.substr(numStart, i - numStart));
            char* endPtr = nullptr;
            const long long parsed = std::strtoll(numStr.c_str(), &endPtr, 10);
            if (endPtr != numStr.c_str() + numStr.size()) return var();
            return var(static_cast<juce::int64>(parsed));
        }
        // Skip simple scalar values before `"id"` (string, number, bool, null).
        if (prefix[i] == '"') {
            ++i;
            while (i < len && prefix[i] != '"') {
                if (prefix[i] == '\\') {
                    i += 2;
                    continue;
                }
                ++i;
            }
            if (i >= len) return var();
            ++i;
        } else if (prefix[i] == '{' || prefix[i] == '[') {
            return var();
        } else {
            while (i < len && prefix[i] != ',' && prefix[i] != '}') ++i;
        }
        skipWs();
        if (i >= len || prefix[i] != ',') return var();
        ++i;
    }
    return var();
}

// Scanner main thread owns and joins the monitor. Its state crosses threads under
// the mutex. Parent death ends the entire scanner even when plug-in discovery hangs.
class ScannerParentWatch {
public:
    explicit ScannerParentWatch(const String& parentId) {
#if JUCE_WINDOWS
        state_->parent.reset(OpenProcess(SYNCHRONIZE, FALSE, static_cast<DWORD>(parentId.getLargeIntValue())));
#else
        state_->parent = static_cast<pid_t>(parentId.getLargeIntValue());
#endif
        const std::weak_ptr<State> weak = state_;
        monitor_ = std::thread([weak]() noexcept {
            try {
                const auto state = weak.lock();
                if (!state) { return; }
                std::unique_lock<std::mutex> lock(state->mutex);
                while (!state->finished) {
#if JUCE_WINDOWS
                    const bool alive = state->parent && WaitForSingleObject(state->parent.get(), 0) == WAIT_TIMEOUT;
#else
                    const bool alive = getppid() == state->parent;
#endif
                    if (!alive) { std::_Exit(1); }
                    state->changed.wait_for(lock, std::chrono::milliseconds(20), [&state] { return state->finished; });
                }
            } catch (...) {
                std::_Exit(1);
            }
        });
    }
    ScannerParentWatch(const ScannerParentWatch&) = delete;
    ScannerParentWatch& operator=(const ScannerParentWatch&) = delete;
    ScannerParentWatch(ScannerParentWatch&&) = delete;
    ScannerParentWatch& operator=(ScannerParentWatch&&) = delete;
    ~ScannerParentWatch() {
        {
            std::lock_guard<std::mutex> lock(state_->mutex);
            state_->finished = true;
        }
        state_->changed.notify_one();
        if (monitor_.joinable()) { monitor_.join(); }
    }
private:
    // Thread-safe parent-monitor state shared between ScannerParentWatch (scanner main thread)
    // and `monitor_` thread under `mutex` / `changed` (Rules 1, 9, and 12).
    struct State {
        std::mutex mutex;
        std::condition_variable changed;
        bool finished = false;
#if JUCE_WINDOWS
        // Stateless handle deleter for Windows parent process handle.
        struct CloseParent {
            void operator()(void* handle) const { CloseHandle(handle); }
        };
        std::unique_ptr<void, CloseParent> parent;
#else
        pid_t parent = 0;
#endif
    };
    // Shared between ScannerParentWatch and its monitor thread so monitor_ never captures raw `this`.
    std::shared_ptr<State> state_ = std::make_shared<State>();
    std::thread monitor_;
};

// Scanner child main thread only. JUCE formats and discovered plugins die before GUI shutdown.
var scanResult(const var& req) {
    StringArray dirs;
    if (auto* arr = req["dirs"].getArray()) {
        for (const auto& d : *arr) { dirs.add(d.toString()); }
    }
    Array<var> list;
    for (const auto& p : scan(dirs, !static_cast<bool>(req["includeEffects"]))) {
        auto o = object();
        auto* d = o.getDynamicObject();
        d->setProperty("uid", p.uid);
        d->setProperty("name", p.name);
        d->setProperty("vendor", p.vendor);
        d->setProperty("version", p.version);
        d->setProperty("path", p.path);
        d->setProperty("isInstrument", p.isInstrument);
        d->setProperty("format", p.format);
        list.add(o);
    }
    auto body = object();
    body.getDynamicObject()->setProperty("plugins", list);
    return body;
}

#if !JUCE_WINDOWS
// RAII owner for a file-backed MAP_SHARED ShmBuffer. Single owner (message thread, then LiveSession).
class MappedShm {
public:
    MappedShm() = default;
    ~MappedShm() { reset(); }
    MappedShm(const MappedShm&) = delete;
    MappedShm& operator=(const MappedShm&) = delete;
    MappedShm(MappedShm&& o) noexcept : ptr_(o.ptr_) { o.ptr_ = nullptr; }
    MappedShm& operator=(MappedShm&& o) noexcept {
        if (this != &o) { reset(); ptr_ = o.ptr_; o.ptr_ = nullptr; }
        return *this;
    }
    bool open(const String& path, String& error) {
        reset();
        ScopedFd fd(::open(path.toRawUTF8(), O_RDWR | O_CLOEXEC));
        if (!fd.valid()) { error = "Cannot open shared memory " + path; return false; }
        struct stat st{};
        if (::fstat(fd.get(), &st) != 0) {
            error = "Cannot stat shared memory " + path;
            return false;
        }
        if (!S_ISREG(st.st_mode)) {
            error = "Shared memory path is not a regular file: " + path;
            return false;
        }
        if (st.st_size < static_cast<off_t>(sizeof(ShmBuffer))) {
            error = "Shared memory file too small: " + path;
            return false;
        }
        void* raw = ::mmap(nullptr, sizeof(ShmBuffer), PROT_READ | PROT_WRITE, MAP_SHARED, fd.get(), 0);
        if (raw == MAP_FAILED) { error = "Cannot mmap shared memory " + path; return false; }
        auto* buf = static_cast<ShmBuffer*>(raw);
        if (buf->header.magic != kShmMagic || buf->header.version != kShmVersion) {
            ::munmap(raw, sizeof(ShmBuffer));
            error = "Shared memory header mismatch";
            return false;
        }
        ptr_ = buf;
        return true;
    }
    void reset() noexcept {
        if (ptr_) { ::munmap(ptr_, sizeof(ShmBuffer)); ptr_ = nullptr; }
    }
    [[nodiscard]] ShmBuffer* get() const noexcept { return ptr_; }
private:
    ShmBuffer* ptr_ = nullptr;
};

// Value type reporting real-time thread policy setup results; written on startup or message thread.
struct RtPolicyStatus {
    bool qosOk = false;
    bool rtPolicyOk = false;
    int qosErr = 0;
    int rtErr = 0;
};

// Configures real-time scheduling policy for `targetThread` derived from the actual render quantum
// (never SHM capacity) and checks every policy return code (C6). Called strictly during quiescent
// startup handshake or control-plane reprepare/scheduling updates — NEVER inside a render block deadline.
RtPolicyStatus applyHostAudioTimeConstraint(std::thread::native_handle_type targetThread,
                                            double sampleRate, int renderQuantumFrames,
                                            bool isCurrentThread) noexcept {
    RtPolicyStatus status;
#if JUCE_MAC
    if (isCurrentThread) {
        status.qosErr = pthread_set_qos_class_self_np(QOS_CLASS_USER_INTERACTIVE, 0);
        status.qosOk = (status.qosErr == 0);
    } else {
        status.qosOk = true;
    }
    mach_timebase_info_data_t tb{};
    const kern_return_t tbRes = mach_timebase_info(&tb);
    if (tbRes != KERN_SUCCESS || tb.numer == 0) {
        status.rtErr = static_cast<int>(tbRes);
        return status;
    }
    const double sr = (sampleRate >= 8000.0 && sampleRate <= 384000.0) ? sampleRate : 48000.0;
    const int frames = std::clamp(renderQuantumFrames, 16, static_cast<int>(kShmMaxFrames));
    const double periodNs = (static_cast<double>(frames) / sr) * 1e9;
    const auto nsToMach = [&](double ns) -> uint32_t {
        return static_cast<uint32_t>(std::max(1.0, ns * static_cast<double>(tb.denom) / static_cast<double>(tb.numer)));
    };
    const uint32_t periodMach = nsToMach(periodNs);
    const uint32_t compMach = std::clamp(nsToMach(periodNs * 0.5), uint32_t{1}, periodMach);
    const uint32_t constraintMach = std::clamp(nsToMach(periodNs * 0.85), compMach, periodMach);
    thread_time_constraint_policy_data_t policy{};
    policy.period = periodMach;
    policy.computation = compMach;
    policy.constraint = constraintMach;
    policy.preemptible = 1;
    const kern_return_t kr = thread_policy_set(
        pthread_mach_thread_np(targetThread),
        THREAD_TIME_CONSTRAINT_POLICY,
        reinterpret_cast<thread_policy_t>(&policy),
        THREAD_TIME_CONSTRAINT_POLICY_COUNT);
    status.rtErr = static_cast<int>(kr);
    status.rtPolicyOk = (kr == KERN_SUCCESS);
#elif !JUCE_WINDOWS
    (void)sampleRate;
    (void)renderQuantumFrames;
    (void)isCurrentThread;
    status.qosOk = true;
    sched_param sp{};
    const int maxPrio = sched_get_priority_max(SCHED_FIFO);
    if (maxPrio > 0) {
        sp.sched_priority = std::max(1, maxPrio / 2);
        status.rtErr = pthread_setschedparam(targetThread, SCHED_FIFO, &sp);
        status.rtPolicyOk = (status.rtErr == 0);
    } else {
        status.rtErr = errno;
    }
#else
    (void)targetThread; (void)sampleRate; (void)renderQuantumFrames; (void)isCurrentThread;
#endif
    return status;
}

// Real-time shared-memory audio session for one live plug-in instance.
// Thread affinity: constructed and destroyed on the JUCE message thread;
// owns `worker_` which runs the real-time block loop until `State::sock` closes.
// `State::scratchBlock` and `State::scratchMidi` are preallocated for `inst->preparedChannels()`
// and worst-case MIDI replay before `worker_` starts, and reallocated only off the worker
// while paused in reprepare(). `State::liveState` is owned and touched solely by `worker_`.
class LiveSession {
public:
    LiveSession(std::shared_ptr<Instance> inst, Instance::LiveModeLease liveLease,
                MappedShm shm, ScopedFd sock,
                double sampleRate, int maxFrames, int renderQuantumFrames)
        : liveLease_(std::move(liveLease)),
          rtSampleRate_(sampleRate),
          rtQuantumFrames_(std::clamp(renderQuantumFrames > 0 ? renderQuantumFrames : maxFrames,
                                      16, static_cast<int>(kShmMaxFrames))) {
        state_->inst = std::move(inst);
        state_->shm = std::move(shm);
        state_->sock = std::move(sock);
        state_->startupSampleRate = rtSampleRate_;
        state_->startupQuantumFrames = rtQuantumFrames_;
        // Use setSize() (16-byte-aligned channelListSize) so subsequent avoidReallocating=true
        // shrink/restore calls in processLiveBlock() never reallocate for >=32 channels (D7).
        state_->scratchBlock.setSize(std::max(2, state_->inst ? state_->inst->preparedChannels() : 2),
                                     static_cast<int>(kShmMaxFrames), false, true, false);
        // C4: Preallocate worst-case replay storage (overflow reconciliation + current block)
        // before starting the worker so host render thread never allocates on MIDI replay.
        state_->scratchMidi.ensureSize(LiveRenderState::kWorstCaseReplayMidiBytes);
        std::shared_ptr<State> workerState = state_;
        worker_ = std::thread([state = std::move(workerState)] { run(state); });
        // C6: Quiescent startup handshake — wait until the worker has applied QoS and
        // real-time thread policy before openLive replies and any render work is accepted.
        std::unique_lock<std::mutex> lk(state_->readyMutex);
        state_->readyCv.wait(lk, [&] { return state_->workerReady; });
        lastPolicy_ = state_->startupPolicy;
    }
    ~LiveSession() {
        state_->stop.store(true, std::memory_order_release);
        if (state_->sock.valid()) ::shutdown(state_->sock.get(), SHUT_RDWR);
        if (worker_.joinable()) worker_.join();
        state_->sock.reset();
        state_->shm.reset();
        // Release LiveReserved mode strictly after the RT worker has exited and SHM/socket are closed.
        liveLease_.release();
        state_->inst.reset();
    }
    LiveSession(const LiveSession&) = delete;
    LiveSession& operator=(const LiveSession&) = delete;
    LiveSession(LiveSession&&) = delete;
    LiveSession& operator=(LiveSession&&) = delete;

    [[nodiscard]] int configuredQuantumFrames() const noexcept { return rtQuantumFrames_; }
    [[nodiscard]] bool rtPolicyApplied() const noexcept { return lastPolicy_.rtPolicyOk; }

    // Message thread only: re-prepares the plug-in, grows scratch for any new bus layout,
    // and updates host worker scheduling off the render thread (C6).
    bool reprepare(double sampleRate, int maxFrames, int renderQuantumFrames, String& error) {
        std::lock_guard<std::mutex> scratchGuard(state_->scratchMutex);
        if (!state_->inst->prepareLive(sampleRate, maxFrames, error)) return false;
        const int neededChannels = std::max(2, state_->inst->preparedChannels());
        if (state_->scratchBlock.getNumChannels() < neededChannels ||
            state_->scratchBlock.getNumSamples() < static_cast<int>(kShmMaxFrames)) {
            state_->scratchBlock.setSize(neededChannels, static_cast<int>(kShmMaxFrames), false, true, false);
        }
        applySchedulingLocked(sampleRate, renderQuantumFrames > 0 ? renderQuantumFrames : maxFrames);
        // D9: Signal the worker to crossfade smoothly from lastOutL/R after prepareLive() resets plugin state.
        state_->reprepared.store(true, std::memory_order_release);
        return true;
    }

    // Message thread only: updates worker RT scheduling period without resetting the plug-in (C2 + C6).
    void updateScheduling(double sampleRate, int renderQuantumFrames) {
        if (renderQuantumFrames <= 0) return;
        applySchedulingLocked(sampleRate, renderQuantumFrames);
    }

private:
    // Shared state between LiveSession (message thread) and its real-time worker thread.
    // Thread affinity: `scratchMutex` guards `scratchBlock`/`scratchMidi`; `liveState` is
    // touched solely by `worker_`; `readyMutex`/`readyCv` synchronize the startup handshake;
    // `sock`/`shm`/`inst` are mutated only before `worker_` starts and after `worker_.join()`.
    // Shared via std::shared_ptr so `worker_` never captures raw `this` (Rules 1 and 12).
    struct State {
        // Shared with Host::instances_ so an open plugin editor modifies this exact live instance.
        std::shared_ptr<Instance> inst;
        MappedShm shm;
        ScopedFd sock;
        std::mutex scratchMutex;
        AudioBuffer<float> scratchBlock;
        MidiBuffer scratchMidi;
        // Touched solely by `worker_`.
        LiveRenderState liveState;
        std::mutex readyMutex;
        std::condition_variable readyCv;
        bool workerReady = false;
        double startupSampleRate = 48000.0;
        int startupQuantumFrames = static_cast<int>(kShmMaxFrames);
        RtPolicyStatus startupPolicy{};
        std::atomic<bool> reprepared{false};
        std::atomic<bool> stop{false};
    };

    void applySchedulingLocked(double sampleRate, int renderQuantumFrames) noexcept {
        const int clampedQuantum = std::clamp(renderQuantumFrames, 16, static_cast<int>(kShmMaxFrames));
        rtSampleRate_ = sampleRate;
        rtQuantumFrames_ = clampedQuantum;
        if (worker_.joinable()) {
            lastPolicy_ = applyHostAudioTimeConstraint(worker_.native_handle(), sampleRate, clampedQuantum,
                                                       /*isCurrentThread=*/false);
            if (!lastPolicy_.rtPolicyOk) {
                (void)std::fprintf(stderr,
                                   "NodeToolVstHost: RT thread policy update failed (err=%d, rate=%.1f, quantum=%d)\n",
                                   lastPolicy_.rtErr, sampleRate, clampedQuantum);
            }
        }
    }

    static void run(const std::shared_ptr<State>& state) noexcept {
        // Stack-only RAII guard ensuring constructor startup handshake never deadlocks on exception.
        struct ReadyGuard {
            std::shared_ptr<State> st;
            bool published = false;
            ~ReadyGuard() noexcept {
                if (!published) {
                    {
                        std::lock_guard<std::mutex> lk(st->readyMutex);
                        st->workerReady = true;
                    }
                    st->readyCv.notify_all();
                }
            }
            ReadyGuard(const ReadyGuard&) = delete;
            ReadyGuard& operator=(const ReadyGuard&) = delete;
        } readyGuard{state, false};

        try {
            const RtPolicyStatus startupPolicy =
                applyHostAudioTimeConstraint(pthread_self(), state->startupSampleRate, state->startupQuantumFrames,
                                             /*isCurrentThread=*/true);
            if (!startupPolicy.rtPolicyOk || !startupPolicy.qosOk) {
                (void)std::fprintf(stderr,
                                   "NodeToolVstHost: startup RT thread policy partial/failed (qosErr=%d, rtErr=%d, rate=%.1f, quantum=%d)\n",
                                   startupPolicy.qosErr, startupPolicy.rtErr, state->startupSampleRate,
                                   state->startupQuantumFrames);
            }
            {
                std::lock_guard<std::mutex> lk(state->readyMutex);
                state->startupPolicy = startupPolicy;
                state->workerReady = true;
                readyGuard.published = true;
            }
            state->readyCv.notify_all();

            auto* shm = state->shm.get();
            while (!state->stop.load(std::memory_order_acquire)) {
                std::uint8_t ping = 0;
                ssize_t r = 0;
                do { r = ::read(state->sock.get(), &ping, 1); } while (r < 0 && errno == EINTR);
                if (r <= 0) break;

                const std::uint64_t seq = shm->header.requestSeq.load(std::memory_order_acquire);
                const std::uint32_t flags = shm->header.flags;
                const std::uint8_t pong = 1;
#ifdef MSG_NOSIGNAL
                constexpr int kSendFlags = MSG_NOSIGNAL;
#else
                constexpr int kSendFlags = 0;
#endif
                if (flags & kShmFlagClose) {
                    shm->header.status = 2;
                    shm->header.responseSeq.store(seq, std::memory_order_release);
                    (void)::send(state->sock.get(), &pong, 1, kSendFlags);
                    break;
                }
                const int frames = static_cast<int>(std::min<std::uint32_t>(shm->header.numFrames, kShmMaxFrames));
                const int numMidi = static_cast<int>(std::min<std::uint32_t>(shm->header.numMidiEvents, kShmMaxMidiEvents));
                const bool resetFlag = (flags & kShmFlagReset) != 0;
                int latency = 0;
                std::uint64_t latencyGen = 0;
                bool ok = false;
                try {
                    std::unique_lock<std::mutex> scratchGuard(state->scratchMutex, std::try_to_lock);
                    if (scratchGuard.owns_lock()) {
                        if (state->reprepared.exchange(false, std::memory_order_acq_rel)) {
                            state->liveState.paused = true;
                        }
                        // Re-assert FTZ/DAZ each block in case a plug-in alters FP control state.
                        const ScopedDenormalGuard denormalGuard;
                        ok = state->inst->processLiveBlock(
                            shm->header.sampleRate, frames, resetFlag,
                            shm->inLeft, shm->inRight, shm->outLeft, shm->outRight,
                            shm->midi, numMidi, state->scratchBlock, state->scratchMidi,
                            &latency, &latencyGen, &state->liveState);
                    } else {
                        // D9 + D6: smooth fade-out and MIDI/reset capture while reprepare() holds scratchMutex.
                        state->liveState.writeContendedBlock(frames, resetFlag, shm->midi, numMidi,
                                                             shm->outLeft, shm->outRight);
                        latency = state->inst->latencySamples();
                        latencyGen = state->inst->latencyGeneration();
                        ok = true;
                    }
                } catch (const std::exception& e) {
                    (void)std::fprintf(stderr, "NodeToolVstHost: unhandled live block exception: %s\n", e.what());
                    latency = state->inst ? state->inst->latencySamples() : 0;
                    latencyGen = state->inst ? state->inst->latencyGeneration() : 0;
                    ok = false;
                } catch (...) {
                    (void)std::fputs("NodeToolVstHost: unhandled unknown live block exception\n", stderr);
                    latency = state->inst ? state->inst->latencySamples() : 0;
                    latencyGen = state->inst ? state->inst->latencyGeneration() : 0;
                    ok = false;
                }
                // Read under the instance lock inside processLiveBlock: a state load changes it.
                shm->header.latencySamples = latency;
                shm->header.latencyGeneration = latencyGen;
                shm->header.status = ok ? 0u : 1u;
                shm->header.responseSeq.store(seq, std::memory_order_release);
                ssize_t w = 0;
                do { w = ::send(state->sock.get(), &pong, 1, kSendFlags); } while (w < 0 && errno == EINTR);
                if (w <= 0) break;
            }
        } catch (const std::exception& e) {
            (void)std::fprintf(stderr, "NodeToolVstHost: unhandled live worker exception: %s\n", e.what());
            state->stop.store(true, std::memory_order_release);
        } catch (...) {
            (void)std::fputs("NodeToolVstHost: unhandled unknown live worker exception\n", stderr);
            state->stop.store(true, std::memory_order_release);
        }
    }

    // Shared between LiveSession and its RT worker thread (Rules 1 and 12).
    std::shared_ptr<State> state_ = std::make_shared<State>();
    // Holds OperatingMode::LiveReserved on `inst` until after `worker_` exits.
    Instance::LiveModeLease liveLease_;
    // Message-thread-only after workerReady becomes true.
    double rtSampleRate_ = 48000.0;
    int rtQuantumFrames_ = static_cast<int>(kShmMaxFrames);
    RtPolicyStatus lastPolicy_{};
    std::thread worker_;
};
#endif

// Message thread only. Owned by Host::editors_.
class EditorWindow final : public DocumentWindow {
public:
    EditorWindow(const String& title, AudioProcessorEditor* editor, std::function<void()> onClose)
        : DocumentWindow(title, Colours::black, DocumentWindow::closeButton | DocumentWindow::minimiseButton),
          onClose_(std::move(onClose)) {
        setUsingNativeTitleBar(true);
        setContentOwned(editor, true);
        setResizable(editor->isResizable(), false);
        centreWithSize(getWidth(), getHeight());
        setVisible(true);
        toFront(true);
    }
    void closeButtonPressed() override { if (onClose_) onClose_(); }

private:
    std::function<void()> onClose_;
};

// Message thread only (except retireInstance(), which transfers std::shared_ptr<Instance> back
// from RenderPool workers under `retiredMutex_` so plug-ins always die on the JUCE message thread).
// Shared via std::shared_ptr from main() solely so async JUCE callbacks, editor close hooks,
// ScanJob completion wakeups, and recording timers hold std::weak_ptr<Host> without raw `this`.
class Host final : public std::enable_shared_from_this<Host>, private Timer {
public:
    explicit Host(std::shared_ptr<StdoutWriter> writer)
        : writer_(std::move(writer)) {
        startTimer(400);
    }
    ~Host() override { shutdown(); }
    Host(const Host&) = delete;
    Host& operator=(const Host&) = delete;
    Host(Host&&) = delete;
    Host& operator=(Host&&) = delete;

    void setOnQuit(std::function<void()> callback) { onQuit_ = std::move(callback); }

    // Runs on the message thread before ScopedJuceInitialiser_GUI tears down.
    void shutdown() {
        if (shuttingDown_) return;
        shuttingDown_ = true;
        stopTimer();
        for (auto& rec : activeRecordings_) {
            if (rec) {
                rec->cancelled = true;
                rec->lease.release();
            }
        }
        activeRecordings_.clear();
        renderCancel_->cancel();
        renderPool_.shutdown();
        for (auto& job : scans_) {
            if (job) signalScanCancel(job->state);
        }
        for (auto& job : scans_) {
            if (!job) continue;
            if (job->reader.joinable()) job->reader.join();
            adoptUnreapedFromState(*job->state);
        }
        scans_.clear();
        scanReaper_.shutdown();
#if !JUCE_WINDOWS
        liveSessions_.clear();
#endif
        editors_.clear();
        for (auto& [_, inst] : instances_) {
            if (inst) inst->setLatencyChangedCallback({});
        }
        instances_.clear();
        drainRetiredInstances();
    }

    // Runs on the message thread.
    void handle(const var& req) {
        if (shuttingDown_) return;
        const var id = req["id"];
        const String cmd = req["cmd"].toString();
        const String key = req["instance"].toString();
        if (cmd == "hello") {
            auto body = object();
            body.getDynamicObject()->setProperty("protocol", PROTOCOL);
            body.getDynamicObject()->setProperty("version", String(NODETOOL_VSTHOST_VERSION));
            body.getDynamicObject()->setProperty("platform", SystemStats::getOperatingSystemName());
            writer_->reply(id, body);
        } else if (cmd == "scan") {
            scanAsync(id, req);
        } else if (cmd == "render") {
#if !JUCE_WINDOWS
            if (liveSessions_.count(key) > 0) {
                writer_->fail(id, "Cannot run offline render on instance with active live session " + key);
                return;
            }
#endif
            if (hasActiveRecording(key)) {
                writer_->fail(id, "Cannot run offline render while editor recording is active on " + key);
                return;
            }
            String error;
            auto inst = ensure(key, req, error, false);
            if (!inst) { writer_->fail(id, error); return; }
            renderAsync(id, std::move(inst), req, editors_.count(key) == 0);
        } else if (cmd == "process") {
#if !JUCE_WINDOWS
            if (liveSessions_.count(key) > 0) {
                writer_->fail(id, "Cannot run offline process on instance with active live session " + key);
                return;
            }
#endif
            if (hasActiveRecording(key)) {
                writer_->fail(id, "Cannot run offline process while editor recording is active on " + key);
                return;
            }
            String error;
            auto inst = ensure(key, req, error, false);
            if (!inst) { writer_->fail(id, error); return; }
            processAsync(id, std::move(inst), req, editors_.count(key) == 0);
        } else if (cmd == "openLive") {
#if !JUCE_WINDOWS
            if (hasActiveRecording(key)) {
                writer_->fail(id, "Cannot start live session while editor recording is active on " + key);
                return;
            }
            String error;
            auto inst = ensure(key, req, error, editors_.count(key) == 0);
            if (!inst) { writer_->fail(id, error); return; }
            const double rate = static_cast<double>(req["sampleRate"]);
            const int maxFrames = std::clamp(static_cast<int>(req["maxBlockFrames"]), 64, static_cast<int>(kShmMaxFrames));
            const int quantumFrames = req.hasProperty("renderQuantumFrames")
                ? std::clamp(static_cast<int>(req["renderQuantumFrames"]), 16, maxFrames)
                : maxFrames;
            // Stop the old session first: its worker must not run while live preparation changes the plug-in.
            liveSessions_.erase(key);
            // Reserve OperatingMode::LiveReserved atomically under inst->lock BEFORE MappedShm/socket setup
            // so no queued RenderPool worker can enter mid-transition (ASTRA-R3-OTH-24).
            // Any early error or exception automatically rolls back the reservation via ~LiveModeLease().
            Instance::LiveModeLease liveLease;
            if (!Instance::acquireLiveLease(inst, rate, maxFrames, liveLease, error)) {
                writer_->fail(id, error);
                return;
            }
            MappedShm shm;
            if (!shm.open(req["shmPath"].toString(), error)) { writer_->fail(id, error); return; }
            const String sockPath = req["sockPath"].toString();
            ScopedFd sock(::socket(AF_UNIX, SOCK_STREAM, 0));
            if (!sock.valid()) { writer_->fail(id, "Cannot create unix socket"); return; }
            (void)setFdFlag(sock.get(), F_GETFD, F_SETFD, static_cast<unsigned>(FD_CLOEXEC));
#if JUCE_MAC
            int noSigPipe = 1;
            ::setsockopt(sock.get(), SOL_SOCKET, SO_NOSIGPIPE, &noSigPipe, sizeof(noSigPipe));
#endif
            sockaddr_un addr{};
            addr.sun_family = AF_UNIX;
            const auto utf8 = sockPath.toRawUTF8();
            if (std::strlen(utf8) >= sizeof(addr.sun_path)) { writer_->fail(id, "Socket path too long"); return; }
            std::strncpy(addr.sun_path, utf8, sizeof(addr.sun_path) - 1);
            if (::connect(sock.get(), reinterpret_cast<sockaddr*>(&addr), sizeof(addr)) != 0) {
                writer_->fail(id, "Cannot connect to live audio socket " + sockPath);
                return;
            }
            std::uint64_t latencyGen = 0;
            const int latency = inst->refreshLatency(&latencyGen);
            std::unique_ptr<LiveSession> session;
            try {
                session = std::make_unique<LiveSession>(std::move(inst), std::move(liveLease),
                                                        std::move(shm), std::move(sock),
                                                        rate, maxFrames, quantumFrames);
            } catch (const std::exception& e) {
                writer_->fail(id, String("Cannot start live session: ") + e.what());
                return;
            } catch (...) {
                writer_->fail(id, "Cannot start live session");
                return;
            }
            const int configuredQuantum = session->configuredQuantumFrames();
            const bool policyApplied = session->rtPolicyApplied();
            liveSessions_[key] = std::move(session);
            auto body = object();
            body.getDynamicObject()->setProperty("latencySamples", latency);
            body.getDynamicObject()->setProperty("latencyGeneration", static_cast<juce::int64>(latencyGen));
            body.getDynamicObject()->setProperty("renderQuantumFrames", configuredQuantum);
            body.getDynamicObject()->setProperty("rtPolicyApplied", policyApplied);
            writer_->reply(id, body);
#else
            writer_->fail(id, "Live shared-memory VST hosting is not supported on Windows yet");
#endif
        } else if (cmd == "prepareLive") {
#if !JUCE_WINDOWS
            if (hasActiveRecording(key)) {
                writer_->fail(id, "Cannot prepare live session while editor recording is active on " + key);
                return;
            }
            auto it = instances_.find(key);
            if (it == instances_.end()) { writer_->fail(id, "Unknown instance " + key); return; }
            String error;
            const double rate = static_cast<double>(req["sampleRate"]);
            const int maxFrames = std::clamp(static_cast<int>(req["maxBlockFrames"]), 64, static_cast<int>(kShmMaxFrames));
            const int quantumFrames = req.hasProperty("renderQuantumFrames")
                ? std::clamp(static_cast<int>(req["renderQuantumFrames"]), 16, maxFrames)
                : maxFrames;
            const bool schedulingOnly = static_cast<bool>(req["schedulingOnly"]);
            int configuredQuantum = quantumFrames;
            bool policyApplied = false;
            if (liveSessions_.count(key) > 0) {
                auto& session = liveSessions_[key];
                if (schedulingOnly) {
                    session->updateScheduling(rate, quantumFrames);
                } else if (!session->reprepare(rate, maxFrames, quantumFrames, error)) {
                    writer_->fail(id, error);
                    return;
                }
                configuredQuantum = session->configuredQuantumFrames();
                policyApplied = session->rtPolicyApplied();
            } else if (!schedulingOnly) {
                if (!it->second->prepareLive(rate, maxFrames, error)) {
                    writer_->fail(id, error);
                    return;
                }
            }
            std::uint64_t latencyGen = 0;
            const int latency = it->second->refreshLatency(&latencyGen);
            auto body = object();
            body.getDynamicObject()->setProperty("latencySamples", latency);
            body.getDynamicObject()->setProperty("latencyGeneration", static_cast<juce::int64>(latencyGen));
            body.getDynamicObject()->setProperty("renderQuantumFrames", configuredQuantum);
            body.getDynamicObject()->setProperty("rtPolicyApplied", policyApplied);
            writer_->reply(id, body);
#else
            writer_->fail(id, "Live shared-memory VST hosting is not supported on Windows yet");
#endif
        } else if (cmd == "getLatency") {
            auto it = instances_.find(key);
            if (it == instances_.end()) { writer_->fail(id, "Unknown instance " + key); return; }
            int latency = 0;
            std::uint64_t latencyGen = 0;
            String error;
            const double rate = req.hasProperty("sampleRate") ? static_cast<double>(req["sampleRate"]) : 0.0;
            const int maxFrames = req.hasProperty("maxBlockFrames") ? (std::max)(64, static_cast<int>(req["maxBlockFrames"])) : 0;
            if (!it->second->probeLiveLatency(rate, maxFrames, latency, error, &latencyGen)) { writer_->fail(id, error); return; }
            auto body = object();
            body.getDynamicObject()->setProperty("latencySamples", latency);
            body.getDynamicObject()->setProperty("latencyGeneration", static_cast<juce::int64>(latencyGen));
            writer_->reply(id, body);
        } else if (cmd == "setState" || cmd == "joinLiveState") {
            String error;
            auto inst = ensure(key, req, error, false);
            if (!inst) { writer_->fail(id, error); return; }
            // A prior live load may have failed or skipped an open editor.
            // Verify on the host message thread before adopting its generation.
            const auto state = req["state"].toString();
            // Compare and restore on the message thread, where editor gestures run.
            // A knob edit after assistant capture must survive the document commit.
            if (req.hasProperty("expectedState") && inst->getState() != req["expectedState"].toString()) {
                generations_[key] = req["generation"];
                const auto current = inst->getState();
                if (auto editor = editors_.find(key); editor != editors_.end()) {
                    editor->second.lastState = current;
                }
                writer_->fail(id, "Editor changed during plugin request. Read its state and retry.");
                writer_->event("state", key, current, generations_[key]);
                return;
            }
            if ((cmd != "joinLiveState" || inst->getState() != state)
                && !inst->setState(state, error)) { writer_->fail(id, error); return; }
            generations_[key] = req["generation"];
            if (auto editor = editors_.find(key); editor != editors_.end()) {
                editor->second.lastState = inst->getState();
            }
            std::uint64_t latencyGen = 0;
            const int latency = inst->refreshLatency(&latencyGen);
            auto body = object();
            body.getDynamicObject()->setProperty("latencySamples", latency);
            body.getDynamicObject()->setProperty("latencyGeneration", static_cast<juce::int64>(latencyGen));
            writer_->reply(id, body);
        } else if (cmd == "setLiveState") {
            auto it = instances_.find(key);
            if (it == instances_.end()) { writer_->fail(id, "Unknown instance " + key); return; }
            if (editors_.count(key) == 0) {
                String error;
                if (!it->second->setState(req["state"].toString(), error)) { writer_->fail(id, error); return; }
            }
            std::uint64_t latencyGen = 0;
            const int latency = it->second->refreshLatency(&latencyGen);
            auto body = object();
            body.getDynamicObject()->setProperty("latencySamples", latency);
            body.getDynamicObject()->setProperty("latencyGeneration", static_cast<juce::int64>(latencyGen));
            writer_->reply(id, body);
        } else if (cmd == "closeLive") {
#if !JUCE_WINDOWS
            liveSessions_.erase(key);
#endif
            writer_->reply(id, object());
        } else if (cmd == "openEditor") {
            String error;
            auto inst = ensure(key, req, error, true);
            if (!inst) { writer_->fail(id, error); return; }
            if (!openEditor(key, *inst, req["title"].toString(), error)) { writer_->fail(id, error); return; }
            generations_[key] = req["generation"];
            auto body = object();
            body.getDynamicObject()->setProperty("hasEditor", true);
            writer_->reply(id, body);
        } else if (cmd == "snapshotEditor") {
            String error;
            auto inst = ensure(key, req, error, true);
            if (!inst) { writer_->fail(id, error); return; }
            if (!openEditor(key, *inst, req["title"].toString(), error)) { writer_->fail(id, error); return; }
            auto* comp = editorComponent(key);
            if (!comp) { writer_->fail(id, "The editor has no component to paint"); return; }
            const float scale = req.hasProperty("scale") ? static_cast<float>(static_cast<double>(req["scale"])) : 1.0f;
            const File out(req["out"].toString());
            if (!writeSnapshot(*comp, scale, out, error)) { writer_->fail(id, error); return; }
            auto body = object();
            body.getDynamicObject()->setProperty("width", comp->getWidth());
            body.getDynamicObject()->setProperty("height", comp->getHeight());
            writer_->reply(id, body);
        } else if (cmd == "recordEditor") {
#if !JUCE_WINDOWS
            if (liveSessions_.count(key) > 0) {
                writer_->fail(id, "Cannot record editor on instance with active live session " + key);
                return;
            }
#endif
            if (hasActiveRecording(key)) {
                writer_->fail(id, "Editor recording is already active on " + key);
                return;
            }
            const double sampleRate = req.hasProperty("sampleRate") ? static_cast<double>(req["sampleRate"]) : 48000.0;
            if (!std::isfinite(sampleRate) || sampleRate < kMinOfflineSampleRate || sampleRate > kMaxOfflineSampleRate) {
                writer_->fail(id, "Unsupported sample rate");
                return;
            }
            const double rawFps = req.hasProperty("fps") ? static_cast<double>(req["fps"]) : 30.0;
            if (!std::isfinite(rawFps) || rawFps < 1.0 || rawFps > 240.0) {
                writer_->fail(id, "fps must be between 1 and 240");
                return;
            }
            const double rawScale = req.hasProperty("scale") ? static_cast<double>(req["scale"]) : 1.0;
            if (!std::isfinite(rawScale) || rawScale < 0.25 || rawScale > 8.0) {
                writer_->fail(id, "scale must be between 0.25 and 8");
                return;
            }
            String error;
            auto inst = ensure(key, req, error, true);
            if (!inst) { writer_->fail(id, error); return; }
            if (!openEditor(key, *inst, req["title"].toString(), error)) { writer_->fail(id, error); return; }
            if (!editorComponent(key)) { writer_->fail(id, "The editor has no component to paint"); return; }
            startRecording(id, key, std::move(inst), req, sampleRate, static_cast<int>(std::lround(rawFps)),
                           static_cast<float>(rawScale));
        } else if (cmd == "closeEditor") {
            closeEditor(key, false);
            writer_->reply(id, object());
        } else if (cmd == "listPresets" || cmd == "selectPreset" || cmd == "getParameters" || cmd == "setParameters") {
            String error;
            auto inst = ensure(key, req, error, /*applyState=*/false);
            if (!inst) { writer_->fail(id, error); return; }
            const bool applyState = (editors_.count(key) == 0);
            const String reqState = req["state"].toString();
            const bool includeMidiCc = static_cast<bool>(req["includeMidiCc"]);
            // Compound Instance methods execute optional initial state restoration, mutation,
            // preset/parameter snapshot, and raw state capture under ONE inst->lock acquisition
            // so concurrent offline workers cannot tear replies (ASTRA-R3-OTH-23).
            var body;
            bool ok = false;
            if (cmd == "listPresets") {
                ok = inst->listPresetsWithState(applyState, reqState, body, error);
            } else if (cmd == "selectPreset") {
                ok = inst->selectPresetAndCapture(applyState, reqState,
                                                  req["presetIndex"], req["presetName"].toString(),
                                                  body, error);
            } else if (cmd == "getParameters") {
                ok = inst->getParametersWithState(applyState, reqState, includeMidiCc, body, error);
            } else {
                const bool includeParams = !req.hasProperty("includeParameters") || static_cast<bool>(req["includeParameters"]);
                ok = inst->setParametersAndCapture(applyState, reqState, req["changes"],
                                                   includeParams, includeMidiCc, body, error);
            }
            if (!ok) { writer_->fail(id, error); return; }
            writer_->reply(id, body);
        } else if (cmd == "getState") {
            auto it = instances_.find(key);
            if (it == instances_.end()) { writer_->fail(id, "Unknown instance " + key); return; }
            auto body = object();
            body.getDynamicObject()->setProperty("state", it->second->getState());
            writer_->reply(id, body);
        } else if (cmd == "dispose") {
            cancelRecordingsForKey(key, "The instance was disposed during the recording");
#if !JUCE_WINDOWS
            liveSessions_.erase(key);
#endif
            closeEditor(key, false);
            if (auto it = instances_.find(key); it != instances_.end() && it->second) {
                it->second->setLatencyChangedCallback({});
            }
            // A render still running keeps its instance until it returns via retireInstance().
            instances_.erase(key);
            generations_.erase(key);
            writer_->reply(id, object());
        } else if (cmd == "quit") {
            if (onQuit_) {
                onQuit_();
            } else if (auto* mm = MessageManager::getInstanceWithoutCreating()) {
                mm->stopDispatchLoop();
            }
        } else {
            writer_->fail(id, "Unknown command " + cmd);
        }
    }

    // Message thread only: called immediately on ScanJob reader completion and periodically for timeout enforcement.
    void reapScans() {
        if (shuttingDown_) return;
        const auto now = std::chrono::steady_clock::now();
        for (auto it = scans_.begin(); it != scans_.end();) {
            auto& job = **it;
            bool readerFinished = false;
            bool processReaped = false;
            bool timedOut = false;
            uint32 exitCode = 1u;
            String raw;
            {
                std::lock_guard<std::mutex> lock(job.state->mutex);
                readerFinished = job.state->readerFinished;
                if (readerFinished) {
                    processReaped = job.state->processReaped;
                    timedOut = job.state->timedOut;
                    exitCode = job.state->exitCode;
                    raw = job.state->result;
                }
            }
            if (!readerFinished) {
                if (!job.replySent && now >= job.state->overallDeadline) {
                    job.replySent = true;
                    writer_->fail(job.id, "Plugin scanner timed out");
                    signalScanCancel(job.state);
                }
                ++it;
                continue;
            }
            if (job.reader.joinable()) {
                job.reader.join();
            }
            if (!processReaped) {
                // Retain ownership of any child process not confirmed exited until async reaping succeeds (ASTRA-R4-OTH-22).
                adoptUnreapedFromState(*job.state);
            }
            if (!job.replySent) {
                job.replySent = true;
                if (timedOut) {
                    writer_->fail(job.id, "Plugin scanner timed out");
                } else if (!processReaped) {
                    writer_->fail(job.id, "Plugin scanner did not exit cleanly");
                } else {
                    const auto offset = raw.lastIndexOf(SCAN_RESULT_PREFIX);
                    const auto result = offset < 0 ? var() : JSON::parse(raw.substring(
                        offset + static_cast<int>(std::strlen(SCAN_RESULT_PREFIX))));
                    if (exitCode != 0u || !result.isObject() || !result["plugins"].isArray()) {
                        writer_->fail(job.id, "Plugin scanner failed");
                    } else {
                        writer_->reply(job.id, result);
                    }
                }
            }
            it = scans_.erase(it);
        }
    }

    // Thread-safe: called by RenderPool workers to ensure Instance destruction runs on the message thread.
    void retireInstance(std::shared_ptr<Instance> inst) {
        if (!inst) return;
        {
            std::lock_guard<std::mutex> lock(retiredMutex_);
            retiredInstances_.push_back(std::move(inst));
        }
        const auto cancelToken = renderPool_.cancelFlag();
        if (!cancelToken->load(std::memory_order_acquire) &&
            !retireDrainScheduled_.exchange(true, std::memory_order_acq_rel)) {
            const std::weak_ptr<Host> weakHost = weak_from_this();
            MessageManager::callAsync([weakHost] {
                if (const auto self = weakHost.lock()) {
                    self->drainRetiredInstances();
                }
            });
        }
    }

    // Message thread only.
    void drainRetiredInstances() {
        retireDrainScheduled_.store(false, std::memory_order_release);
        std::vector<std::shared_ptr<Instance>> toDrop;
        {
            std::lock_guard<std::mutex> lock(retiredMutex_);
            toDrop.swap(retiredInstances_);
        }
        toDrop.clear();
    }

private:
    // The instance for `key`, loaded with the requested plug-in. `applyState`
    // sets the request's state now; a render applies it on its own thread
    // instead, under the lock, so two queued renders cannot swap states.
    std::shared_ptr<Instance> ensure(const String& key, const var& req, String& error, bool applyState) {
        if (key.isEmpty()) { error = "Missing instance"; return nullptr; }
        const String path = req["path"].toString(), uid = req["uid"].toString();
        auto& slot = instances_[key];
        if (!slot || slot->path() != path || (uid.isNotEmpty() && slot->uid() != uid)) {
            cancelRecordingsForKey(key, "The instance was replaced during the recording");
#if !JUCE_WINDOWS
            liveSessions_.erase(key);
#endif
            closeEditor(key, false);
            if (slot) slot->setLatencyChangedCallback({});
            auto inst = std::make_shared<Instance>();
            if (!inst->load(path, uid, error)) { instances_.erase(key); return nullptr; }
            const std::weak_ptr<Host> weakHost = weak_from_this();
            inst->setLatencyChangedCallback([weakHost, key](int lat, std::uint64_t gen) {
                if (const auto self = weakHost.lock()) {
                    if (!self->shuttingDown_) {
                        self->writer_->latencyEvent(key, lat, gen);
                    }
                }
            });
            slot = std::move(inst);
        }
        const bool editing = editors_.count(key) > 0;
        if (applyState && !editing && !slot->setState(req["state"].toString(), error)) return nullptr;
        return slot;
    }

    void scanAsync(const var& id, const var& req) {
        auto job = std::make_unique<ScanJob>();
        job->id = id;
        const auto timeoutMs = static_cast<long long>(std::llround(configuredScanTimeoutMs()));
        job->state->overallDeadline = std::chrono::steady_clock::now() + std::chrono::milliseconds(timeoutMs);
#if JUCE_WINDOWS
        const auto parentId = String(static_cast<int64>(GetCurrentProcessId()));
#else
        const auto parentId = String(static_cast<int64>(getpid()));
#endif
        const String exePath = File::getSpecialLocation(File::currentExecutableFile).getFullPathName();
        const String reqJson = JSON::toString(req, true);
        if (!launchScanProcess(*job->state, exePath, reqJson, parentId)) {
            writer_->fail(id, "Cannot start plugin scanner");
            return;
        }
        const std::shared_ptr<ScanState> state = job->state;
        const std::weak_ptr<Host> weakHost = weak_from_this();
        try {
            job->reader = std::thread([state, weakHost] { runScanReader(state, weakHost); });
        } catch (...) {
            if (!killAndReapScanChild(*job->state)) {
                adoptUnreapedFromState(*job->state);
            }
            writer_->fail(id, "Cannot start plugin scanner reader");
            return;
        }
        scans_.push_back(std::move(job));
    }

    // Moves a worker's std::shared_ptr<Instance> back to the message thread on scope exit.
    // Thread affinity: stack-only RAII guard on a RenderPool worker thread.
    struct RetireGuard {
        std::weak_ptr<Host> host;
        std::shared_ptr<Instance>& ref;
        RetireGuard(std::weak_ptr<Host> h, std::shared_ptr<Instance>& r) noexcept
            : host(std::move(h)), ref(r) {}
        ~RetireGuard() noexcept {
            try {
                if (ref) {
                    if (const auto h = host.lock()) {
                        h->retireInstance(std::move(ref));
                    }
                }
            } catch (...) {
                (void)std::fputs("NodeToolVstHost: retireInstance failed\n", stderr);
            }
        }
        RetireGuard(const RetireGuard&) = delete;
        RetireGuard& operator=(const RetireGuard&) = delete;
        RetireGuard(RetireGuard&&) = delete;
        RetireGuard& operator=(RetireGuard&&) = delete;
    };

    void renderAsync(const var& id, std::shared_ptr<Instance> inst, const var& req, bool applyState) {
        const double rate = static_cast<double>(req["sampleRate"]);
        juce::int64 frames = 0;
        String validationError;
        if (!parseValidatedFrameCount(req["frames"], frames, "Render", validationError)) {
            writer_->fail(id, validationError);
            return;
        }
        juce::int64 expectedBytes = 0;
        if (!validateOfflineAudioParams(rate, frames, "Render", expectedBytes, validationError)) {
            writer_->fail(id, validationError);
            return;
        }
        const String outPath = req["out"].toString();
        if (!File::isAbsolutePath(outPath)) { writer_->fail(id, "Render output must be an absolute path"); return; }
        std::vector<NoteEvent> events;
        if (auto* arr = req["events"].getArray()) {
            events.reserve(static_cast<std::size_t>(arr->size()));
            for (const auto& e : *arr) {
                events.push_back({ static_cast<int>(e["pitch"]), static_cast<int>(e["velocity"]),
                                   static_cast<int64>(e["startFrame"]), static_cast<int64>(e["gateOffFrame"]) });
            }
        }
        const File out(outPath);
        const String state = req["state"].toString();
        const std::shared_ptr<StdoutWriter> writer = writer_;
        const std::weak_ptr<Host> weakHost = weak_from_this();
        const std::shared_ptr<const std::atomic<bool>> cancel = renderPool_.cancelFlag();
        const std::shared_ptr<CancellationContext> renderCancel = renderCancel_;
        const bool submitted = renderPool_.submit(
            [id, taskInst = std::move(inst), taskEvents = std::move(events), rate, frames, out, state, applyState,
             writer, weakHost, cancel, renderCancel]() mutable {
                RetireGuard retireGuard{weakHost, taskInst};
                try {
                    if (cancel->load(std::memory_order_acquire) || renderCancel->isCancelled()) return;
                    AudioBuffer<float> buffer;
                    String error;
                    // renderWithState acquires setup locks in MessageManager -> inst->lock order,
                    // then holds ONLY inst->lock during processBlock and releases it before file I/O.
                    if (!renderWithState(*taskInst, applyState, state, rate, frames, taskEvents,
                                         buffer, error, cancel.get(), renderCancel.get())) {
                        if (!cancel->load(std::memory_order_acquire) && !renderCancel->isCancelled()) {
                            writer->fail(id, error);
                        }
                        return;
                    }
                    if (cancel->load(std::memory_order_acquire) || renderCancel->isCancelled()) return;
                    if (!writePlanarF32(buffer, out)) {
                        if (!cancel->load(std::memory_order_acquire) && !renderCancel->isCancelled()) {
                            writer->fail(id, "Cannot write " + out.getFullPathName());
                        }
                        return;
                    }
                    auto body = object();
                    body.getDynamicObject()->setProperty("channels", 2);
                    body.getDynamicObject()->setProperty("frames", frames);
                    writer->reply(id, body);
                } catch (const std::exception& e) {
                    if (!cancel->load(std::memory_order_acquire) && !renderCancel->isCancelled()) {
                        writer->fail(id, String("Render failed: ") + e.what());
                    }
                } catch (...) {
                    if (!cancel->load(std::memory_order_acquire) && !renderCancel->isCancelled()) {
                        writer->fail(id, "Render failed with internal error");
                    }
                }
            });
        if (!submitted) {
            writer_->fail(id, "Render queue is full");
        }
    }

    void processAsync(const var& id, std::shared_ptr<Instance> inst, const var& req, bool applyState) {
        const double rate = static_cast<double>(req["sampleRate"]);
        juce::int64 frames = 0;
        String validationError;
        // Validate sample rate, duration, frame count, and byte count BEFORE opening or allocating
        // any input buffer (ASTRA-R3-OTH-29).
        if (!parseValidatedFrameCount(req["frames"], frames, "Process buffer", validationError)) {
            writer_->fail(id, validationError);
            return;
        }
        juce::int64 expectedBytes = 0;
        if (!validateOfflineAudioParams(rate, frames, "Process buffer", expectedBytes, validationError)) {
            writer_->fail(id, validationError);
            return;
        }
        const String inPath = req["in"].toString();
        const String outPath = req["out"].toString();
        if (!File::isAbsolutePath(inPath)) { writer_->fail(id, "Process input must be an absolute path"); return; }
        if (!File::isAbsolutePath(outPath)) { writer_->fail(id, "Process output must be an absolute path"); return; }
        const File inFile(inPath), outFile(outPath);
        const String state = req["state"].toString();
        const std::shared_ptr<StdoutWriter> writer = writer_;
        const std::weak_ptr<Host> weakHost = weak_from_this();
        const std::shared_ptr<const std::atomic<bool>> cancel = renderPool_.cancelFlag();
        const std::shared_ptr<CancellationContext> renderCancel = renderCancel_;
        const bool submitted = renderPool_.submit(
            [id, taskInst = std::move(inst), rate, frames, inFile, outFile, state, applyState,
             writer, weakHost, cancel, renderCancel]() mutable {
                RetireGuard retireGuard{weakHost, taskInst};
                try {
                    if (cancel->load(std::memory_order_acquire) || renderCancel->isCancelled()) return;
                    AudioBuffer<float> input, output;
                    String error;
                    if (!readPlanarF32Validated(inFile, input, rate, frames, error)) {
                        if (!cancel->load(std::memory_order_acquire) && !renderCancel->isCancelled()) {
                            writer->fail(id, error);
                        }
                        return;
                    }
                    if (cancel->load(std::memory_order_acquire) || renderCancel->isCancelled()) return;
                    // processWithState acquires setup locks in MessageManager -> inst->lock order,
                    // then holds ONLY inst->lock during processBlock and releases it before file I/O.
                    if (!processWithState(*taskInst, applyState, state, rate, input, output, error,
                                          cancel.get(), renderCancel.get())) {
                        if (!cancel->load(std::memory_order_acquire) && !renderCancel->isCancelled()) {
                            writer->fail(id, error);
                        }
                        return;
                    }
                    if (cancel->load(std::memory_order_acquire) || renderCancel->isCancelled()) return;
                    if (!writePlanarF32(output, outFile)) {
                        if (!cancel->load(std::memory_order_acquire) && !renderCancel->isCancelled()) {
                            writer->fail(id, "Cannot write " + outFile.getFullPathName());
                        }
                        return;
                    }
                    auto body = object();
                    body.getDynamicObject()->setProperty("channels", 2);
                    body.getDynamicObject()->setProperty("frames", frames);
                    writer->reply(id, body);
                } catch (const std::exception& e) {
                    if (!cancel->load(std::memory_order_acquire) && !renderCancel->isCancelled()) {
                        writer->fail(id, String("Process failed: ") + e.what());
                    }
                } catch (...) {
                    if (!cancel->load(std::memory_order_acquire) && !renderCancel->isCancelled()) {
                        writer->fail(id, "Process failed with internal error");
                    }
                }
            });
        if (!submitted) {
            writer_->fail(id, "Render queue is full");
        }
    }

    Component* editorComponent(const String& key) {
        auto it = editors_.find(key);
        if (it == editors_.end() || !it->second.window) return nullptr;
        return it->second.window->getContentComponent();
    }

    static bool writeSnapshot(Component& comp, float scale, const File& out, String& error) {
       #if JUCE_MAC
        // Plug-in editors draw into their own native view: render the window's view tree.
        if (auto* top = comp.getTopLevelComponent(); top != nullptr && top->getPeer() != nullptr) {
            out.getParentDirectory().createDirectory();
            if (nativeViewSnapshotPng(top->getPeer()->getNativeHandle(), out.getFullPathName().toRawUTF8(), scale))
                return true;
        }
       #endif
        const auto img = comp.createComponentSnapshot(comp.getLocalBounds(), true, scale);
        out.getParentDirectory().createDirectory();
        out.deleteFile();
        FileOutputStream stream(out);
        PNGImageFormat png;
        if (!stream.openedOk() || !png.writeImageToStream(img, stream)) {
            error = "Could not write " + out.getFullPathName();
            return false;
        }
        return true;
    }

    // One offline editor recording. Touched exclusively on the JUCE message thread.
    // Shared with Timer::callAfterDelay via std::weak_ptr so ~Host() cancels immediately.
    struct Recording {
        var id;
        String key;
        // Shared with Host::instances_ so recording can verify exact instance identity.
        std::shared_ptr<Instance> inst;
        // Exclusive OperatingMode::RecordingActive reservation for the recording's lifetime.
        Instance::RecordingModeLease lease;
        std::uint64_t editorToken = 0;
        std::vector<NoteEvent> events;
        double sampleRate = 48000.0;
        int fps = 30;
        int block = 1600;
        juce::int64 from = 0, to = 0, pos = 0;
        int videoFrame = 0, written = 0;
        float scale = 1.0f;
        bool cancelled = false;
        File outDir;
        AudioBuffer<float> buffer;
    };

    [[nodiscard]] bool hasActiveRecording(const String& key) const noexcept {
        for (const auto& rec : activeRecordings_) {
            if (rec && !rec->cancelled && rec->key == key) {
                return true;
            }
        }
        return false;
    }

    void cancelRecordingsForKey(const String& key, const String& reason,
                                std::optional<std::uint64_t> expectedEditorToken = std::nullopt) {
        std::vector<std::shared_ptr<Recording>> toCancel;
        for (auto it = activeRecordings_.begin(); it != activeRecordings_.end();) {
            if (*it && (*it)->key == key &&
                (!expectedEditorToken.has_value() || (*it)->editorToken == *expectedEditorToken)) {
                toCancel.push_back(*it);
                it = activeRecordings_.erase(it);
            } else {
                ++it;
            }
        }
        for (auto& rec : toCancel) {
            if (!rec->cancelled) {
                rec->cancelled = true;
                rec->lease.release();
                if (!shuttingDown_) {
                    writer_->fail(rec->id, reason);
                }
            }
        }
    }

    void finishRecording(const std::shared_ptr<Recording>& rec) {
        if (rec) {
            rec->cancelled = true;
            rec->lease.release();
        }
        const auto it = std::find(activeRecordings_.begin(), activeRecordings_.end(), rec);
        if (it != activeRecordings_.end()) {
            activeRecordings_.erase(it);
        }
    }

    Component* validateRecordingTarget(const std::shared_ptr<Recording>& rec, String& error) {
        const auto instIt = instances_.find(rec->key);
        if (instIt == instances_.end() || instIt->second != rec->inst) {
            error = "The instance changed during the recording";
            return nullptr;
        }
        const auto edIt = editors_.find(rec->key);
        if (edIt == editors_.end() || edIt->second.token != rec->editorToken || !edIt->second.window) {
            error = "The editor closed during the recording";
            return nullptr;
        }
        auto* comp = edIt->second.window->getContentComponent();
        if (!comp) {
            error = "The editor closed during the recording";
            return nullptr;
        }
        return comp;
    }

    void startRecording(const var& id, const String& key, std::shared_ptr<Instance> inst,
                        const var& req, double sampleRate, int fps, float scale) {
        const auto edIt = editors_.find(key);
        if (edIt == editors_.end() || !edIt->second.window) {
            writer_->fail(id, "The editor has no component to paint");
            return;
        }
        auto rec = std::make_shared<Recording>();
        rec->id = id;
        rec->key = key;
        rec->inst = std::move(inst);
        rec->editorToken = edIt->second.token;
        rec->sampleRate = sampleRate;
        rec->fps = fps;
        rec->block = jmax(1, static_cast<int>(std::lround(rec->sampleRate / static_cast<double>(rec->fps))));
        rec->from = static_cast<juce::int64>(req["fromFrame"]);
        rec->to = static_cast<juce::int64>(req["toFrame"]);
        rec->scale = scale;
        rec->outDir = File(req["outDir"].toString());
        rec->outDir.createDirectory();
        if (auto* arr = req["events"].getArray()) {
            rec->events.reserve(static_cast<std::size_t>(arr->size()));
            for (const auto& e : *arr) {
                NoteEvent n;
                n.pitch = static_cast<int>(e["pitch"]);
                n.velocity = jlimit(1, 127, static_cast<int>(e["velocity"]));
                n.startFrame = static_cast<juce::int64>(e["startFrame"]);
                n.gateOffFrame = static_cast<juce::int64>(e["gateOffFrame"]);
                rec->events.push_back(n);
            }
        }
        String error;
        // Reserve exclusive OperatingMode::RecordingActive across all timer ticks (ASTRA-R3-OTH-25).
        if (!Instance::acquireRecordingLease(rec->inst, rec->sampleRate, rec->block, rec->lease, error)) {
            writer_->fail(id, error);
            return;
        }
        const int channels = std::max(2, rec->inst->preparedChannels());
        rec->buffer.setSize(channels, rec->block);
        activeRecordings_.push_back(rec);
        stepRecording(std::move(rec));
    }

    void stepRecording(std::shared_ptr<Recording> rec) {
        if (!rec || rec->cancelled || shuttingDown_) return;
        String targetErr;
        if (!validateRecordingTarget(rec, targetErr)) {
            writer_->fail(rec->id, targetErr);
            finishRecording(rec);
            return;
        }
        // Render silently up to the first frame to capture, so the plug-in holds the right state.
        do {
            MidiBuffer midi;
            const auto a = rec->pos, b = rec->pos + rec->block;
            for (const auto& n : rec->events) {
                if (n.gateOffFrame >= a && n.gateOffFrame < b)
                    midi.addEvent(MidiMessage::noteOff(1, n.pitch), static_cast<int>(n.gateOffFrame - a));
                if (n.startFrame >= a && n.startFrame < b)
                    midi.addEvent(MidiMessage::noteOn(1, n.pitch, static_cast<uint8>(n.velocity)),
                                  static_cast<int>(n.startFrame - a));
            }
            rec->buffer.clear();
            String blockErr;
            if (!rec->inst->processRecordingBlock(rec->buffer, midi, blockErr)) {
                writer_->fail(rec->id, blockErr);
                finishRecording(rec);
                return;
            }
            rec->pos = b;
            ++rec->videoFrame;
        } while (rec->pos <= rec->from && rec->pos < rec->to);

        if (rec->pos > rec->to + rec->block) {
            auto body = object();
            body.getDynamicObject()->setProperty("frames", rec->written);
            writer_->reply(rec->id, body);
            finishRecording(rec);
            return;
        }
        // Give the editor's timers ~2 ticks of real time to pick up the new state, then paint.
        const std::weak_ptr<Host> weakHost = weak_from_this();
        const std::weak_ptr<Recording> weakRec = rec;
        Timer::callAfterDelay(34, [weakHost, weakRec] {
            const auto self = weakHost.lock();
            const auto r = weakRec.lock();
            if (!self || !r || r->cancelled || self->shuttingDown_) return;
            self->onRecordingTimerTick(r);
        });
    }

    void onRecordingTimerTick(const std::shared_ptr<Recording>& rec) {
        String targetErr;
        auto* c = validateRecordingTarget(rec, targetErr);
        if (!c) {
            writer_->fail(rec->id, targetErr);
            finishRecording(rec);
            return;
        }
        String error;
        const auto file = rec->outDir.getChildFile(String::formatted("frame_%05d.png", rec->videoFrame - 1));
        if (!writeSnapshot(*c, rec->scale, file, error)) {
            writer_->fail(rec->id, error);
            finishRecording(rec);
            return;
        }
        ++rec->written;
        if (rec->pos >= rec->to) {
            auto body = object();
            body.getDynamicObject()->setProperty("frames", rec->written);
            writer_->reply(rec->id, body);
            finishRecording(rec);
            return;
        }
        stepRecording(rec);
    }

    bool openEditor(const String& key, Instance& inst, const String& title, String& error) {
        if (auto it = editors_.find(key); it != editors_.end()) {
            if (it->second.window) { it->second.window->toFront(true); }
            return true;
        }
        auto* plugin = inst.plugin();
        if (!plugin->hasEditor()) { error = plugin->getName() + " has no editor"; return false; }
        // Headless harnesses exercise the editor session and polling without an OS window.
        if (SystemStats::getEnvironmentVariable("QT_QPA_PLATFORM", {}) == "offscreen") {
            Editor session;
            session.token = ++nextEditorToken_;
            session.lastState = inst.getState();
            editors_[key] = std::move(session);
            return true;
        }
        auto* editor = plugin->createEditorIfNeeded();
        if (!editor) { error = plugin->getName() + " did not create its editor"; return false; }
       #if JUCE_MAC
        Process::setDockIconVisible(true);
       #endif
        Process::makeForegroundProcess();
        Editor e;
        e.token = ++nextEditorToken_;
        const std::uint64_t editorToken = e.token;
        const std::weak_ptr<Host> weakHost = weak_from_this();
        e.window = std::make_unique<EditorWindow>(title.isNotEmpty() ? title : plugin->getName(), editor,
            [weakHost, key, editorToken] {
                MessageManager::callAsync([weakHost, key, editorToken] {
                    if (const auto self = weakHost.lock()) {
                        if (!self->shuttingDown_) {
                            self->closeEditor(key, true, editorToken);
                        }
                    }
                });
            });
        e.lastState = inst.getState();
        editors_[key] = std::move(e);
        return true;
    }

    void closeEditor(const String& key, bool announce,
                     std::optional<std::uint64_t> expectedToken = std::nullopt) {
        auto it = editors_.find(key);
        if (it == editors_.end()) {
            // A delayed close callback for an already-closed editor must never touch a replacement
            // editor or recording; unconditional closeEditor/dispose still cancels any recording for key.
            if (!expectedToken.has_value()) {
                cancelRecordingsForKey(key, "The editor closed during the recording");
            }
            return;
        }
        if (expectedToken.has_value() && it->second.token != *expectedToken) {
            return;
        }
        cancelRecordingsForKey(key, "The editor closed during the recording", it->second.token);
        it->second.window.reset();
        editors_.erase(it);
        if (announce && !shuttingDown_) {
            if (auto inst = instances_.find(key); inst != instances_.end()) {
                writer_->event("editorClosed", key, inst->second->getState(), generations_[key]);
            }
        }
    }

    // The editor changes the sound by setting parameters inside the plug-in;
    // poll its state and announce each change. Also enforces scan timeouts.
    void timerCallback() override {
        if (shuttingDown_) return;
        reapScans();
        for (auto& [key, editor] : editors_) {
            auto inst = instances_.find(key);
            if (inst == instances_.end()) continue;
            // C2: tryGetState() holds `lock` only for getStateInformation(), never for Base64/JSON/stdout.
            const auto maybeState = inst->second->tryGetState();
            if (!maybeState.has_value()) continue;
            const auto& state = *maybeState;
            if (state != editor.lastState) {
                editor.lastState = state;
                writer_->event("state", key, state, generations_[key]);
            }
        }
    }

    // Move-only owner of a scanner child process that did not reach confirmed exit within
    // ScanJob's bounded kill/reap window (ASTRA-R4-OTH-22).
    // Thread affinity: moved from ScanState on the message thread (after ScanJob::reader joins)
    // into ScanProcessReaper under ReaperState::mutex, then polled on the reaper thread.
    struct UnreapedScanProcess {
#if JUCE_WINDOWS
        ScopedWinHandle processHandle;
        ScopedWinHandle jobHandle;
#else
        pid_t childPid = -1;
#endif
        [[nodiscard]] bool valid() const noexcept {
#if JUCE_WINDOWS
            return processHandle.valid() || jobHandle.valid();
#else
            return childPid > 0;
#endif
        }
    };

    // Asynchronous reaper retaining ownership of unreaped scanner child handles/PIDs until exit
    // is confirmed by WaitForSingleObject/waitpid (or bounded Host::shutdown()) (ASTRA-R4-OTH-22).
    // Thread affinity: adopt() and shutdown() run on the JUCE message thread; `reaperThread_`
    // is lazily spawned on first adopt() and synchronized with ReaperState::mutex / cv.
    class ScanProcessReaper {
    public:
        ScanProcessReaper() = default;
        ~ScanProcessReaper() { shutdown(); }
        ScanProcessReaper(const ScanProcessReaper&) = delete;
        ScanProcessReaper& operator=(const ScanProcessReaper&) = delete;
        ScanProcessReaper(ScanProcessReaper&&) = delete;
        ScanProcessReaper& operator=(ScanProcessReaper&&) = delete;

        void adopt(UnreapedScanProcess proc) {
            if (!proc.valid()) return;
            bool needSpawn = false;
            {
                std::lock_guard<std::mutex> lock(state_->mutex);
                state_->pending.push_back(std::move(proc));
                if (!state_->stopping && !started_) {
                    started_ = true;
                    needSpawn = true;
                }
            }
            if (needSpawn) {
                try {
                    std::shared_ptr<ReaperState> workerState = state_;
                    reaperThread_ = std::thread([state = std::move(workerState)] { run(state); });
                } catch (...) {
                    std::lock_guard<std::mutex> lock(state_->mutex);
                    started_ = false;
                    (void)std::fputs("NodeToolVstHost: failed to start scan process reaper thread\n", stderr);
                }
            }
            state_->cv.notify_one();
        }

        void shutdown() noexcept {
            std::thread toJoin;
            {
                std::lock_guard<std::mutex> lock(state_->mutex);
                state_->stopping = true;
                toJoin = std::move(reaperThread_);
                started_ = false;
            }
            state_->cv.notify_all();
            if (toJoin.joinable()) {
                toJoin.join();
            }
            std::vector<UnreapedScanProcess> remaining;
            {
                std::lock_guard<std::mutex> lock(state_->mutex);
                remaining.swap(state_->pending);
            }
            if (!remaining.empty()) {
                reapBatchBounded(remaining, kScanReaperShutdownWaitMs);
                if (!remaining.empty()) {
                    (void)std::fprintf(stderr,
                                       "NodeToolVstHost: %zu scan child process(es) remained unreaped at shutdown\n",
                                       remaining.size());
                }
            }
        }

    private:
        // Shared state between ScanProcessReaper (message thread) and `reaperThread_` (Rules 1 and 12).
        struct ReaperState {
            std::mutex mutex;
            std::condition_variable cv;
            bool stopping = false;
            std::vector<UnreapedScanProcess> pending;
        };

        static bool tryReapOne(UnreapedScanProcess& proc) noexcept {
#if JUCE_WINDOWS
            if (!proc.processHandle.valid()) {
                proc.jobHandle.reset();
                return true;
            }
            if (proc.jobHandle.valid()) {
                (void)::TerminateJobObject(proc.jobHandle.get(), 1u);
            }
            (void)::TerminateProcess(proc.processHandle.get(), 1u);
            if (::WaitForSingleObject(proc.processHandle.get(), 0) == WAIT_OBJECT_0) {
                proc.processHandle.reset();
                proc.jobHandle.reset();
                return true;
            }
            return false;
#else
            if (proc.childPid <= 0) return true;
            (void)::kill(-proc.childPid, SIGKILL);
            (void)::kill(proc.childPid, SIGKILL);
            int status = 0;
            pid_t wp = 0;
            do {
                wp = ::waitpid(proc.childPid, &status, WNOHANG);
            } while (wp < 0 && errno == EINTR);
            if (wp == proc.childPid || (wp < 0 && errno == ECHILD)) {
                proc.childPid = -1;
                return true;
            }
            return false;
#endif
        }

        static void reapBatchOnce(std::vector<UnreapedScanProcess>& batch) noexcept {
            batch.erase(
                std::remove_if(batch.begin(), batch.end(),
                               [](UnreapedScanProcess& proc) noexcept { return tryReapOne(proc); }),
                batch.end());
        }

        static void reapBatchBounded(std::vector<UnreapedScanProcess>& batch, int maxMs) noexcept {
            const auto deadline = std::chrono::steady_clock::now() + std::chrono::milliseconds(maxMs);
            for (;;) {
                reapBatchOnce(batch);
                if (batch.empty() || std::chrono::steady_clock::now() >= deadline) {
                    return;
                }
                std::this_thread::sleep_for(std::chrono::milliseconds(10));
            }
        }

        static void run(const std::shared_ptr<ReaperState>& state) noexcept {
            try {
                for (;;) {
                    std::vector<UnreapedScanProcess> batch;
                    {
                        std::unique_lock<std::mutex> lock(state->mutex);
                        state->cv.wait(lock, [&state] {
                            return !state->pending.empty() || state->stopping;
                        });
                        if (state->stopping) {
                            // Leave any remaining entries in state->pending so shutdown() performs
                            // one bounded final reap pass after joining reaperThread_.
                            break;
                        }
                        if (state->pending.empty()) {
                            continue;
                        }
                        batch.swap(state->pending);
                    }
                    reapBatchOnce(batch);
                    std::unique_lock<std::mutex> lock(state->mutex);
                    if (!batch.empty()) {
                        for (auto& proc : batch) {
                            state->pending.push_back(std::move(proc));
                        }
                    }
                    if (state->stopping) {
                        break;
                    }
                    if (!state->pending.empty()) {
                        (void)state->cv.wait_for(lock, std::chrono::milliseconds(kScanReaperPollIntervalMs),
                                                 [&state] { return state->stopping; });
                    }
                }
            } catch (const std::exception& e) {
                (void)std::fprintf(stderr, "NodeToolVstHost: unhandled scan reaper exception: %s\n", e.what());
            } catch (...) {
                (void)std::fputs("NodeToolVstHost: unhandled unknown scan reaper exception\n", stderr);
            }
        }

        // Shared between ScanProcessReaper and `reaperThread_` (Rules 1 and 12).
        std::shared_ptr<ReaperState> state_ = std::make_shared<ReaperState>();
        bool started_ = false;
        std::thread reaperThread_;
    };

    // Synchronized state shared between ScanJob (message thread) and its cancellable reader thread.
    // Thread affinity: process handles/fds and `overallDeadline` are initialized by launchScanProcess()/
    // scanAsync() on the message thread before spawning `reader`, then owned by `reader` until it joins;
    // any unreaped child handle/PID remaining after `reader.join()` is moved into Host::scanReaper_ on
    // the message thread. `mutex` guards `result`/`exitCode`/`timedOut`/`processReaped`/`readerFinished`;
    // `wakeMutex` (POSIX) guards `wakeWrite`; `cancelMutex` (Windows) guards `cancelEvent`.
    // Shared via std::shared_ptr so `reader` never captures raw `this` (Rules 1 and 12).
    struct ScanState {
        std::mutex mutex;
        String result;
        uint32 exitCode = 1u;
        bool timedOut = false;
        // True ONLY when waitpid/WaitForSingleObject confirmed child exit (ASTRA-R4-OTH-22).
        bool processReaped = false;
        // True once `reader` has finished reading and bounded reap attempts.
        bool readerFinished = false;
        // Immutable after scanAsync() spawns `reader`.
        std::chrono::steady_clock::time_point overallDeadline{};
        std::atomic<bool> cancelled{false};
#if JUCE_WINDOWS
        ScopedWinHandle processHandle;
        ScopedWinHandle jobHandle;
        ScopedWinHandle stdoutRead;
        std::mutex cancelMutex;
        ScopedWinHandle cancelEvent;
#else
        pid_t childPid = -1;
        ScopedFd stdoutRead;
        ScopedFd wakeRead;
        std::mutex wakeMutex;
        ScopedFd wakeWrite;
#endif
    };

    void adoptUnreapedFromState(ScanState& state) {
        UnreapedScanProcess proc;
#if JUCE_WINDOWS
        proc.processHandle = std::move(state.processHandle);
        proc.jobHandle = std::move(state.jobHandle);
#else
        if (state.childPid > 0) {
            proc.childPid = state.childPid;
            state.childPid = -1;
        }
#endif
        if (proc.valid()) {
            scanReaper_.adopt(std::move(proc));
        }
    }

    static void signalScanCancel(const std::shared_ptr<ScanState>& state) noexcept {
        state->cancelled.store(true, std::memory_order_release);
#if JUCE_WINDOWS
        std::lock_guard<std::mutex> lock(state->cancelMutex);
        if (state->cancelEvent.valid()) {
            (void)::SetEvent(state->cancelEvent.get());
        }
#else
        std::lock_guard<std::mutex> lock(state->wakeMutex);
        signalWakePipe(state->wakeWrite);
#endif
    }

    static bool launchScanProcess(ScanState& state, const String& exePath,
                                  const String& reqJson, const String& parentId) {
#if JUCE_WINDOWS
        ScopedWinHandle job(::CreateJobObjectW(nullptr, nullptr));
        if (!job.valid()) return false;
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION jeli{};
        jeli.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        if (!::SetInformationJobObject(job.get(), JobObjectExtendedLimitInformation, &jeli, sizeof(jeli))) {
            return false;
        }
        ScopedWinHandle cancelEvent(::CreateEventW(nullptr, TRUE, FALSE, nullptr));
        if (!cancelEvent.valid()) return false;

        SECURITY_ATTRIBUTES sa{};
        sa.nLength = sizeof(sa);
        sa.bInheritHandle = TRUE;
        HANDLE rawRead = nullptr;
        HANDLE rawWrite = nullptr;
        if (!::CreatePipe(&rawRead, &rawWrite, &sa, 0)) return false;
        ScopedWinHandle readEnd(rawRead);
        ScopedWinHandle writeEnd(rawWrite);
        if (!::SetHandleInformation(readEnd.get(), HANDLE_FLAG_INHERIT, 0)) return false;

        ScopedWinHandle nulIn(::CreateFileW(L"NUL", GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE,
                                            &sa, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr));

        const std::wstring wExe(exePath.toWideCharPointer());
        std::wstring cmdLine = quoteWindowsArg(wExe) + L" --scan " +
                               quoteWindowsArg(std::wstring(reqJson.toWideCharPointer())) + L" " +
                               quoteWindowsArg(std::wstring(parentId.toWideCharPointer()));
        std::vector<wchar_t> mutableCmd(cmdLine.begin(), cmdLine.end());
        mutableCmd.push_back(L'\0');

        STARTUPINFOW si{};
        si.cb = sizeof(si);
        si.dwFlags = STARTF_USESTDHANDLES;
        si.hStdInput = nulIn.valid() ? nulIn.get() : ::GetStdHandle(STD_INPUT_HANDLE);
        si.hStdOutput = writeEnd.get();
        si.hStdError = ::GetStdHandle(STD_ERROR_HANDLE);

        PROCESS_INFORMATION pi{};
        if (!::CreateProcessW(wExe.c_str(), mutableCmd.data(), nullptr, nullptr, TRUE,
                              CREATE_NO_WINDOW | CREATE_SUSPENDED, nullptr, nullptr, &si, &pi)) {
            return false;
        }
        ScopedWinHandle procHandle(pi.hProcess);
        ScopedWinHandle threadHandle(pi.hThread);
        if (!::AssignProcessToJobObject(job.get(), procHandle.get())) {
            (void)::TerminateProcess(procHandle.get(), 1u);
            (void)::WaitForSingleObject(procHandle.get(), static_cast<DWORD>(kScanKillReapTimeoutMs));
            return false;
        }
        if (::ResumeThread(threadHandle.get()) == static_cast<DWORD>(-1)) {
            (void)::TerminateJobObject(job.get(), 1u);
            (void)::WaitForSingleObject(procHandle.get(), static_cast<DWORD>(kScanKillReapTimeoutMs));
            return false;
        }
        writeEnd.reset();
        state.jobHandle = std::move(job);
        state.processHandle = std::move(procHandle);
        state.stdoutRead = std::move(readEnd);
        {
            std::lock_guard<std::mutex> lock(state.cancelMutex);
            state.cancelEvent = std::move(cancelEvent);
        }
        return true;
#else
        int pipeFds[2]{-1, -1};
        if (::pipe(pipeFds) != 0) return false;
        ScopedFd readEnd(pipeFds[0]);
        ScopedFd writeEnd(pipeFds[1]);
        if (!setFdFlag(readEnd.get(), F_GETFD, F_SETFD, static_cast<unsigned>(FD_CLOEXEC)) ||
            !setFdFlag(readEnd.get(), F_GETFL, F_SETFL, static_cast<unsigned>(O_NONBLOCK)) ||
            !setFdFlag(writeEnd.get(), F_GETFD, F_SETFD, static_cast<unsigned>(FD_CLOEXEC))) {
            return false;
        }
        {
            std::lock_guard<std::mutex> lock(state.wakeMutex);
            (void)createWakePipe(state.wakeRead, state.wakeWrite);
        }

        std::string arg0 = exePath.toStdString();
        std::string arg1 = "--scan";
        std::string arg2 = reqJson.toStdString();
        std::string arg3 = parentId.toStdString();
        std::array<char*, 5> argv{arg0.data(), arg1.data(), arg2.data(), arg3.data(), nullptr};

        const pid_t pid = ::fork();
        if (pid < 0) {
            state.wakeRead.reset();
            std::lock_guard<std::mutex> lock(state.wakeMutex);
            state.wakeWrite.reset();
            return false;
        }
        if (pid == 0) {
            // Child process: isolate in its own process group so teardown kills descendants too.
            (void)::setpgid(0, 0);
            while (::dup2(writeEnd.get(), STDOUT_FILENO) < 0 && errno == EINTR) {}
            const int devNull = ::open("/dev/null", O_RDONLY);
            if (devNull >= 0) {
                while (::dup2(devNull, STDIN_FILENO) < 0 && errno == EINTR) {}
                if (devNull > STDERR_FILENO) ::close(devNull);
            }
            if (readEnd.get() > STDERR_FILENO) ::close(readEnd.get());
            if (writeEnd.get() > STDERR_FILENO && writeEnd.get() != STDOUT_FILENO) ::close(writeEnd.get());
            std::signal(SIGPIPE, SIG_DFL);
            ::execv(argv[0], argv.data());
            ::_exit(127);
        }
        (void)::setpgid(pid, pid);
        writeEnd.reset();
        state.stdoutRead = std::move(readEnd);
        state.childPid = pid;
        return true;
#endif
    }

    static bool killAndReapScanChild(ScanState& state) noexcept {
#if JUCE_WINDOWS
        state.stdoutRead.reset();
        if (!state.processHandle.valid()) {
            state.jobHandle.reset();
            return true;
        }
        if (state.jobHandle.valid()) {
            (void)::TerminateJobObject(state.jobHandle.get(), 1u);
        }
        (void)::TerminateProcess(state.processHandle.get(), 1u);
        const DWORD waitRes = ::WaitForSingleObject(state.processHandle.get(),
                                                    static_cast<DWORD>(kScanKillReapTimeoutMs));
        if (waitRes == WAIT_OBJECT_0) {
            state.processHandle.reset();
            state.jobHandle.reset();
            return true;
        }
        // Keep processHandle and jobHandle intact on timeout so ScanProcessReaper retains
        // ownership until exit is confirmed (ASTRA-R4-OTH-22).
        return false;
#else
        state.stdoutRead.reset();
        if (state.childPid <= 0) return true;
        const pid_t pid = state.childPid;
        siginfo_t si{};
        si.si_pid = 0;
        const bool alreadyExited = (::waitid(P_PID, static_cast<id_t>(pid), &si, WEXITED | WNOHANG | WNOWAIT) == 0 &&
                                    si.si_pid == pid);
        // Kill the entire scanner process group while `pid` is still unreaped (no PID reuse).
        (void)::kill(-pid, SIGTERM);
        (void)::kill(pid, SIGTERM);
        if (!alreadyExited) {
            const auto graceEnd = std::chrono::steady_clock::now() + std::chrono::milliseconds(kScanTermGraceMs);
            while (std::chrono::steady_clock::now() < graceEnd) {
                si.si_pid = 0;
                const int wr = ::waitid(P_PID, static_cast<id_t>(pid), &si, WEXITED | WNOHANG | WNOWAIT);
                if ((wr == 0 && si.si_pid == pid) || (wr < 0 && errno == ECHILD)) {
                    break;
                }
                std::this_thread::sleep_for(std::chrono::milliseconds(5));
            }
        }
        (void)::kill(-pid, SIGKILL);
        (void)::kill(pid, SIGKILL);
        const auto reapEnd = std::chrono::steady_clock::now() + std::chrono::milliseconds(kScanKillReapTimeoutMs);
        for (;;) {
            int status = 0;
            const pid_t wp = ::waitpid(pid, &status, WNOHANG);
            if (wp == pid || (wp < 0 && errno == ECHILD)) {
                state.childPid = -1;
                return true;
            }
            if (wp < 0 && errno == EINTR) continue;
            if (std::chrono::steady_clock::now() >= reapEnd) {
                return false;
            }
            std::this_thread::sleep_for(std::chrono::milliseconds(5));
        }
#endif
    }

    static void runScanReader(const std::shared_ptr<ScanState>& state,
                              const std::weak_ptr<Host>& weakHost) noexcept {
        try {
            std::string rawOutput;
            bool stdoutEof = false;
            bool childExited = false;
            bool childReaped = false;
            bool timedOut = false;
            uint32 exitCode = 1u;
            const auto overallDeadline = state->overallDeadline;

#if JUCE_WINDOWS
            bool hasPostExitDeadline = false;
            std::chrono::steady_clock::time_point postExitDeadline{};
            bool hasPostEofDeadline = false;
            std::chrono::steady_clock::time_point postEofDeadline{};
            std::array<char, 16384> buf{};

            // Bounded per-turn drain so continuous scanner/descendant stdout can never starve
            // cancellation or deadlines (ASTRA-R4-OTH-21).
            const auto drainPipe = [&] {
                std::size_t drainedThisTurn = 0;
                const auto turnDeadline = std::chrono::steady_clock::now() +
                                          std::chrono::milliseconds(kMaxScanDrainMsPerTurn);
                while (state->stdoutRead.valid()) {
                    if (state->cancelled.load(std::memory_order_acquire)) break;
                    const auto now = std::chrono::steady_clock::now();
                    if (!childExited && now >= overallDeadline) break;
                    if (hasPostExitDeadline && now >= postExitDeadline) break;
                    if (drainedThisTurn >= kMaxScanDrainBytesPerTurn || now >= turnDeadline) break;

                    DWORD avail = 0;
                    if (!::PeekNamedPipe(state->stdoutRead.get(), nullptr, 0, nullptr, &avail, nullptr)) {
                        stdoutEof = true;
                        state->stdoutRead.reset();
                        break;
                    }
                    if (avail == 0) break;
                    const DWORD toRead = static_cast<DWORD>(std::min<std::size_t>(avail, buf.size()));
                    DWORD got = 0;
                    if (!::ReadFile(state->stdoutRead.get(), buf.data(), toRead, &got, nullptr) || got == 0) {
                        stdoutEof = true;
                        state->stdoutRead.reset();
                        break;
                    }
                    drainedThisTurn += static_cast<std::size_t>(got);
                    if (rawOutput.size() < kMaxScanOutputBytes) {
                        const std::size_t take = std::min<std::size_t>(got, kMaxScanOutputBytes - rawOutput.size());
                        rawOutput.append(buf.data(), take);
                    }
                }
            };

            for (;;) {
                if (state->cancelled.load(std::memory_order_acquire)) {
                    childReaped = killAndReapScanChild(*state);
                    exitCode = 1u;
                    break;
                }
                if (!childExited && std::chrono::steady_clock::now() >= overallDeadline) {
                    timedOut = true;
                    childReaped = killAndReapScanChild(*state);
                    exitCode = 1u;
                    break;
                }
                drainPipe();
                if (state->cancelled.load(std::memory_order_acquire)) {
                    childReaped = killAndReapScanChild(*state);
                    exitCode = 1u;
                    break;
                }
                if (!childExited && state->processHandle.valid() &&
                    ::WaitForSingleObject(state->processHandle.get(), 0) == WAIT_OBJECT_0) {
                    childExited = true;
                    childReaped = true;
                    DWORD code = 1u;
                    if (::GetExitCodeProcess(state->processHandle.get(), &code)) {
                        exitCode = static_cast<uint32>(code);
                    }
                    drainPipe();
                    if (!stdoutEof) {
                        hasPostExitDeadline = true;
                        postExitDeadline = std::chrono::steady_clock::now() +
                                           std::chrono::milliseconds(kScanPostExitDrainMs);
                    }
                }
                if (childExited && stdoutEof) {
                    break;
                }
                if (childExited && hasPostExitDeadline && std::chrono::steady_clock::now() >= postExitDeadline) {
                    state->stdoutRead.reset();
                    if (state->jobHandle.valid()) {
                        (void)::TerminateJobObject(state->jobHandle.get(), 1u);
                    }
                    break;
                }
                if (stdoutEof && !childExited) {
                    if (!hasPostEofDeadline) {
                        hasPostEofDeadline = true;
                        postEofDeadline = std::chrono::steady_clock::now() +
                                          std::chrono::milliseconds(kScanKillReapTimeoutMs);
                    } else if (std::chrono::steady_clock::now() >= postEofDeadline) {
                        childReaped = killAndReapScanChild(*state);
                        exitCode = 1u;
                        break;
                    }
                }
                HANDLE waitHandles[2]{};
                DWORD waitCount = 0;
                {
                    std::lock_guard<std::mutex> lock(state->cancelMutex);
                    if (state->cancelEvent.valid()) waitHandles[waitCount++] = state->cancelEvent.get();
                }
                if (!childExited && state->processHandle.valid()) {
                    waitHandles[waitCount++] = state->processHandle.get();
                }
                if (waitCount > 0) {
                    (void)::WaitForMultipleObjects(waitCount, waitHandles, FALSE,
                                                   static_cast<DWORD>(kFallbackPollTimeoutMs));
                } else {
                    std::this_thread::sleep_for(std::chrono::milliseconds(10));
                }
            }
            state->stdoutRead.reset();
            if (childReaped) {
                state->processHandle.reset();
                state->jobHandle.reset();
            }
#else
            bool hasPostExitDeadline = false;
            std::chrono::steady_clock::time_point postExitDeadline{};
            bool hasPostEofDeadline = false;
            std::chrono::steady_clock::time_point postEofDeadline{};
            bool wakeUsable = state->wakeRead.valid();
            std::array<char, 16384> buf{};

            // Bounded per-turn drain so continuous scanner/descendant stdout can never starve
            // cancellation or deadlines (ASTRA-R4-OTH-21).
            const auto drainStdoutNonBlocking = [&] {
                std::size_t drainedThisTurn = 0;
                const auto turnDeadline = std::chrono::steady_clock::now() +
                                          std::chrono::milliseconds(kMaxScanDrainMsPerTurn);
                while (state->stdoutRead.valid()) {
                    if (state->cancelled.load(std::memory_order_acquire)) break;
                    const auto now = std::chrono::steady_clock::now();
                    if (!childExited && now >= overallDeadline) break;
                    if (hasPostExitDeadline && now >= postExitDeadline) break;
                    if (drainedThisTurn >= kMaxScanDrainBytesPerTurn || now >= turnDeadline) break;

                    const ssize_t r = ::read(state->stdoutRead.get(), buf.data(), buf.size());
                    if (r > 0) {
                        drainedThisTurn += static_cast<std::size_t>(r);
                        if (rawOutput.size() < kMaxScanOutputBytes) {
                            const std::size_t take = std::min<std::size_t>(
                                static_cast<std::size_t>(r), kMaxScanOutputBytes - rawOutput.size());
                            rawOutput.append(buf.data(), take);
                        }
                        continue;
                    }
                    if (r == 0) {
                        stdoutEof = true;
                        state->stdoutRead.reset();
                        break;
                    }
                    if (errno == EINTR) continue;
                    if (errno == EAGAIN || errno == EWOULDBLOCK) break;
                    stdoutEof = true;
                    state->stdoutRead.reset();
                    break;
                }
            };

            for (;;) {
                if (state->cancelled.load(std::memory_order_acquire)) {
                    childReaped = killAndReapScanChild(*state);
                    exitCode = 1u;
                    break;
                }
                if (!childExited && std::chrono::steady_clock::now() >= overallDeadline) {
                    timedOut = true;
                    childReaped = killAndReapScanChild(*state);
                    exitCode = 1u;
                    break;
                }
                if (!childExited && state->childPid > 0) {
                    siginfo_t si{};
                    si.si_pid = 0;
                    const int wr = ::waitid(P_PID, static_cast<id_t>(state->childPid), &si,
                                            WEXITED | WNOHANG | WNOWAIT);
                    if ((wr == 0 && si.si_pid == state->childPid) || (wr < 0 && errno == ECHILD)) {
                        childExited = true;
                        if (!stdoutEof) drainStdoutNonBlocking();
                        if (stdoutEof) break;
                        hasPostExitDeadline = true;
                        postExitDeadline = std::chrono::steady_clock::now() +
                                           std::chrono::milliseconds(kScanPostExitDrainMs);
                    }
                }
                if (childExited && stdoutEof) {
                    break;
                }
                if (childExited && hasPostExitDeadline && std::chrono::steady_clock::now() >= postExitDeadline) {
                    // Scanner child exited, but a descendant kept stdout open; stop reading and
                    // kill lingering members of the scanner process group before reaping `childPid`.
                    state->stdoutRead.reset();
                    if (state->childPid > 0) {
                        (void)::kill(-state->childPid, SIGKILL);
                    }
                    break;
                }
                if (stdoutEof && !childExited) {
                    if (!hasPostEofDeadline) {
                        hasPostEofDeadline = true;
                        postEofDeadline = std::chrono::steady_clock::now() +
                                          std::chrono::milliseconds(kScanKillReapTimeoutMs);
                    } else if (std::chrono::steady_clock::now() >= postEofDeadline) {
                        childReaped = killAndReapScanChild(*state);
                        exitCode = 1u;
                        break;
                    }
                }

                pollfd pfds[2]{};
                nfds_t nfds = 0;
                int stdoutSlot = -1;
                int wakeSlot = -1;
                if (!stdoutEof && state->stdoutRead.valid()) {
                    stdoutSlot = static_cast<int>(nfds);
                    pfds[nfds].fd = state->stdoutRead.get();
                    pfds[nfds].events = POLLIN;
                    ++nfds;
                }
                if (wakeUsable && state->wakeRead.valid()) {
                    wakeSlot = static_cast<int>(nfds);
                    pfds[nfds].fd = state->wakeRead.get();
                    pfds[nfds].events = POLLIN;
                    ++nfds;
                }
                int timeoutMs = kFallbackPollTimeoutMs;
                if (childExited && hasPostExitDeadline) {
                    const auto rem = std::chrono::duration_cast<std::chrono::milliseconds>(
                                         postExitDeadline - std::chrono::steady_clock::now())
                                         .count();
                    timeoutMs = static_cast<int>(std::clamp<long long>(rem, 1, kFallbackPollTimeoutMs));
                } else if (!childExited) {
                    const auto rem = std::chrono::duration_cast<std::chrono::milliseconds>(
                                         overallDeadline - std::chrono::steady_clock::now())
                                         .count();
                    timeoutMs = static_cast<int>(std::clamp<long long>(rem, 1, kFallbackPollTimeoutMs));
                }
                if (nfds == 0) {
                    std::this_thread::sleep_for(std::chrono::milliseconds(10));
                    continue;
                }
                const int ready = ::poll(pfds, nfds, timeoutMs);
                if (ready < 0) {
                    if (errno == EINTR) continue;
                    break;
                }
                if (ready > 0) {
                    if (wakeSlot >= 0) {
                        if (hasAnyPollFlag(pfds[wakeSlot].revents, static_cast<unsigned>(POLLIN))) {
                            drainWakePipe(state->wakeRead);
                        }
                        if (hasAnyPollFlag(pfds[wakeSlot].revents, kPollErrorMask)) {
                            wakeUsable = false;
                        }
                    }
                    if (stdoutSlot >= 0 && hasAnyPollFlag(pfds[stdoutSlot].revents, kPollReadMask)) {
                        drainStdoutNonBlocking();
                    }
                }
            }

            if (!state->cancelled.load(std::memory_order_acquire) && childExited && !childReaped &&
                state->childPid > 0) {
                int status = 0;
                pid_t wp = 0;
                do {
                    wp = ::waitpid(state->childPid, &status, WNOHANG);
                } while (wp < 0 && errno == EINTR);
                if (wp == state->childPid) {
                    childReaped = true;
                    exitCode = WIFEXITED(status) ? static_cast<uint32>(WEXITSTATUS(status)) : 1u;
                    state->childPid = -1;
                } else if (wp < 0 && errno == ECHILD) {
                    childReaped = true;
                    state->childPid = -1;
                } else {
                    childReaped = killAndReapScanChild(*state);
                    exitCode = 1u;
                }
            } else if (!childReaped && state->childPid > 0) {
                childReaped = killAndReapScanChild(*state);
                exitCode = 1u;
            }
            state->stdoutRead.reset();
#endif

            {
                std::lock_guard<std::mutex> lock(state->mutex);
                state->result = String::fromUTF8(rawOutput.data(), static_cast<int>(rawOutput.size()));
                state->exitCode = exitCode;
                state->timedOut = timedOut;
                state->processReaped = childReaped;
                state->readerFinished = true;
            }
        } catch (const std::exception& e) {
            (void)std::fprintf(stderr, "NodeToolVstHost: unhandled scan reader exception: %s\n", e.what());
            const bool reapedOnErr = killAndReapScanChild(*state);
            {
                std::lock_guard<std::mutex> lock(state->mutex);
                state->exitCode = 1u;
                state->processReaped = reapedOnErr;
                state->readerFinished = true;
            }
        } catch (...) {
            (void)std::fputs("NodeToolVstHost: unhandled unknown scan reader exception\n", stderr);
            const bool reapedOnErr = killAndReapScanChild(*state);
            {
                std::lock_guard<std::mutex> lock(state->mutex);
                state->exitCode = 1u;
                state->processReaped = reapedOnErr;
                state->readerFinished = true;
            }
        }

        try {
            if (MessageManager::getInstanceWithoutCreating() != nullptr) {
                MessageManager::callAsync([weakHost] {
                    if (const auto self = weakHost.lock()) {
                        self->reapScans();
                    }
                });
            }
        } catch (...) {
            // Host::timerCallback() periodically calls reapScans() if async wakeup allocation fails.
            (void)std::fputs("NodeToolVstHost: failed to post scan completion wakeup\n", stderr);
        }
    }

    // Message thread owns the scan job and joins its cancellable reader in bounded time before destruction.
    // Thread affinity: constructed and destroyed exclusively on the JUCE message thread.
    struct ScanJob {
        ScanJob() = default;
        ~ScanJob() {
            signalScanCancel(state);
            if (reader.joinable()) {
                reader.join();
            }
#if JUCE_WINDOWS
            std::lock_guard<std::mutex> lock(state->cancelMutex);
            state->cancelEvent.reset();
#else
            state->wakeRead.reset();
            std::lock_guard<std::mutex> lock(state->wakeMutex);
            state->wakeWrite.reset();
#endif
        }
        ScanJob(const ScanJob&) = delete;
        ScanJob& operator=(const ScanJob&) = delete;
        ScanJob(ScanJob&&) = delete;
        ScanJob& operator=(ScanJob&&) = delete;

        var id;
        // Shared with `reader` thread so ScanState outlives cancellation/reap without raw `this` (Rules 1 and 12).
        std::shared_ptr<ScanState> state = std::make_shared<ScanState>();
        std::thread reader;
        bool replySent = false;
    };

    // Message thread only: tracks an open plugin editor window, monotonic identity token, and last polled state.
    struct Editor {
        std::unique_ptr<EditorWindow> window;
        String lastState;
        std::uint64_t token = 0;
    };

    // Shared with main() and StdinReader so all threads emit JSON replies cleanly.
    std::shared_ptr<StdoutWriter> writer_;
    std::function<void()> onQuit_;
    // Shared with RenderPool worker tasks so Host::shutdown() aborts pending MessageManager::Lock waits
    // without capturing raw pointers (Rules 1 and 12).
    std::shared_ptr<CancellationContext> renderCancel_ = std::make_shared<CancellationContext>();
    RenderPool renderPool_;
    ScanProcessReaper scanReaper_;
    std::vector<std::unique_ptr<ScanJob>> scans_;
    std::vector<std::shared_ptr<Recording>> activeRecordings_;
    // Render workers and live sessions retain the same plugin while the host owns editors.
    std::map<String, std::shared_ptr<Instance>> instances_;
    std::map<String, Editor> editors_;
    std::map<String, var> generations_;
#if !JUCE_WINDOWS
    std::map<String, std::unique_ptr<LiveSession>> liveSessions_;
#endif
    std::mutex retiredMutex_;
    std::vector<std::shared_ptr<Instance>> retiredInstances_;
    std::atomic<bool> retireDrainScheduled_{false};
    std::uint64_t nextEditorToken_ = 0;
    bool shuttingDown_ = false;
};

// Bounded chunked stdin reader with explicit UTF-8 length decoding and clean interruption.
// Thread affinity: constructed, started, stopped, and joined on the main thread; requestStop()
// is thread-safe (callable from StdoutWriter or Host quit hook); `thread_` is the sole reader of stdin.
class StdinReader {
public:
    StdinReader(std::weak_ptr<Host> host, std::shared_ptr<StdoutWriter> writer) {
        state_->host = std::move(host);
        state_->writer = std::move(writer);
    }

    ~StdinReader() { (void)stopAndJoin(); }
    StdinReader(const StdinReader&) = delete;
    StdinReader& operator=(const StdinReader&) = delete;
    StdinReader(StdinReader&&) = delete;
    StdinReader& operator=(StdinReader&&) = delete;

    [[nodiscard]] bool start() {
        if (started_) return true;
#if !JUCE_WINDOWS
        {
            std::lock_guard<std::mutex> wakeLock(state_->wakeMutex);
            (void)createWakePipe(state_->wakeRead, state_->wakeWrite);
        }
        try {
            std::shared_ptr<State> workerState = state_;
            thread_ = std::thread([state = std::move(workerState)] { run(state); });
        } catch (...) {
            state_->wakeRead.reset();
            std::lock_guard<std::mutex> wakeLock(state_->wakeMutex);
            state_->wakeWrite.reset();
            return false;
        }
        started_ = true;
        return true;
#else
        HANDLE stdinHandle = ::GetStdHandle(STD_INPUT_HANDLE);
        if (stdinHandle == nullptr || stdinHandle == INVALID_HANDLE_VALUE) {
            return false;
        }
        {
            std::lock_guard<std::mutex> winLock(state_->winMutex);
            state_->winInitDone = false;
            state_->winInitOk = false;
            state_->winExited = false;
            state_->winInRead = false;
            state_->winThreadHandle.reset();
            state_->winStdinHandle = stdinHandle;
        }
        try {
            std::shared_ptr<State> workerState = state_;
            thread_ = std::thread([state = std::move(workerState)] { run(state); });
        } catch (...) {
            return false;
        }
        bool initOk = false;
        {
            std::unique_lock<std::mutex> winLock(state_->winMutex);
            state_->winCv.wait(winLock, [&] { return state_->winInitDone; });
            initOk = state_->winInitOk;
        }
        if (!initOk) {
            if (thread_.joinable()) {
                thread_.join();
            }
            return false;
        }
        started_ = true;
        return true;
#endif
    }

    void requestStop() noexcept {
        state_->stop.store(true, std::memory_order_release);
#if JUCE_WINDOWS
        std::lock_guard<std::mutex> lock(state_->winMutex);
        if (state_->winInRead && state_->winThreadHandle.valid()) {
            (void)::CancelSynchronousIo(state_->winThreadHandle.get());
            if (state_->winStdinHandle != nullptr && state_->winStdinHandle != INVALID_HANDLE_VALUE) {
                (void)::CancelIoEx(state_->winStdinHandle, nullptr);
            }
        }
#else
        std::lock_guard<std::mutex> wakeLock(state_->wakeMutex);
        signalWakePipe(state_->wakeWrite);
#endif
    }

    // Returns true when `thread_` exited and joined cleanly. On Windows, if cancellation fails to
    // unblock ReadFile() within kStdinShutdownCancelTimeoutMs, detaches `thread_` (retaining
    // `std::shared_ptr<State>` and its stack read buffer) and returns false so main() exits via std::_Exit(1).
    [[nodiscard]] bool stopAndJoin() noexcept {
        requestStop();
#if JUCE_WINDOWS
        bool exited = true;
        if (started_) {
            const auto terminalDeadline = std::chrono::steady_clock::now() +
                                          std::chrono::milliseconds(kStdinShutdownCancelTimeoutMs);
            std::unique_lock<std::mutex> winLock(state_->winMutex);
            while (!state_->winExited) {
                const auto now = std::chrono::steady_clock::now();
                if (now >= terminalDeadline) {
                    break;
                }
                if (state_->winInRead && state_->winThreadHandle.valid()) {
                    (void)::CancelSynchronousIo(state_->winThreadHandle.get());
                    if (state_->winStdinHandle != nullptr && state_->winStdinHandle != INVALID_HANDLE_VALUE) {
                        (void)::CancelIoEx(state_->winStdinHandle, nullptr);
                    }
                }
                const auto rem = std::chrono::duration_cast<std::chrono::milliseconds>(terminalDeadline - now);
                const auto waitStep = std::min(rem, std::chrono::milliseconds(kWinCancelRetryIntervalMs));
                (void)state_->winCv.wait_for(
                    winLock, std::max(waitStep, std::chrono::milliseconds(1)),
                    [&] { return state_->winExited; });
            }
            exited = state_->winExited;
        }
        started_ = false;
        if (exited) {
            if (thread_.joinable()) {
                thread_.join();
            }
            return true;
        }
        if (thread_.joinable()) {
            thread_.detach();
        }
        return false;
#else
        if (thread_.joinable()) {
            thread_.join();
        }
        started_ = false;
        // `wakeRead` is only read by `thread_` (now joined); `wakeWrite` reset is serialized
        // with any concurrent late requestStop() via `wakeMutex` (ASTRA-R3-OTH-26).
        state_->wakeRead.reset();
        {
            std::lock_guard<std::mutex> wakeLock(state_->wakeMutex);
            state_->wakeWrite.reset();
        }
        return true;
#endif
    }

private:
    // Synchronized state shared between StdinReader and its reader thread.
    // Thread affinity: `wakeMutex` (POSIX) guards `wakeWrite`; `wakeRead` is touched only by
    // start(), `thread_`, and stopAndJoin() after `thread_.join()`; `winMutex`/`winCv` (Windows)
    // guard cancel handles, startup/exit flags, and `winInRead`.
    // Shared via std::shared_ptr so `thread_` never captures raw `this` (Rules 1 and 12).
    struct State {
        std::weak_ptr<Host> host;
        // Shared with main() and Host so parse/size errors emit through the single stdout writer.
        std::shared_ptr<StdoutWriter> writer;
        std::atomic<bool> stop{false};
#if JUCE_WINDOWS
        std::mutex winMutex;
        std::condition_variable winCv;
        ScopedWinHandle winThreadHandle;
        HANDLE winStdinHandle = INVALID_HANDLE_VALUE;  // Non-owning process stdin handle.
        bool winInitDone = false;
        bool winInitOk = false;
        bool winInRead = false;
        bool winExited = false;
#else
        std::mutex wakeMutex;
        ScopedFd wakeRead;
        ScopedFd wakeWrite;
#endif
    };

    static void shrinkIfLarge(std::string& buffer) {
        buffer.clear();
        if (buffer.capacity() > kStdinShrinkThresholdBytes) {
            std::string().swap(buffer);
        }
    }

    // Returns true if the reader loop should exit (quit command received).
    static bool dispatchLine(const std::shared_ptr<State>& state, std::string& line) {
        if (!line.empty() && line.back() == '\r') {
            line.pop_back();
        }
        if (line.empty()) return false;

        if (line.find('\0') != std::string::npos ||
            !CharPointer_UTF8::isValidString(line.data(), static_cast<int>(line.size()))) {
            state->writer->fail(var(), "Request is not valid UTF-8 JSON");
            shrinkIfLarge(line);
            return false;
        }
        const String utf8 = String::fromUTF8(line.data(), static_cast<int>(line.size()));
        shrinkIfLarge(line);

        const var req = JSON::parse(utf8);
        if (!req.isObject()) {
            state->writer->fail(var(), "Request is not a JSON object");
            return false;
        }
        const bool isQuit = req["cmd"].toString() == "quit";
        const std::weak_ptr<Host> weakHost = state->host;
        if (MessageManager::getInstanceWithoutCreating() != nullptr) {
            MessageManager::callAsync([weakHost, req] {
                if (const auto self = weakHost.lock()) {
                    self->handle(req);
                }
            });
        }
        return isQuit;
    }

    static void requestDispatchStopNoThrow() noexcept {
        try {
            if (MessageManager::getInstanceWithoutCreating() != nullptr) {
                MessageManager::callAsync([] {
                    if (auto* mm = MessageManager::getInstanceWithoutCreating()) {
                        mm->stopDispatchLoop();
                    }
                });
            }
        } catch (...) {
            (void)std::fputs("NodeToolVstHost: failed to post dispatch loop stop from stdin reader\n", stderr);
        }
    }

    static void run(const std::shared_ptr<State>& state) noexcept {
        bool quitDispatched = false;
#if JUCE_WINDOWS
        // Stack-only RAII guard on reader thread ensuring winInitDone/winExited are published
        // and the duplicated thread handle is closed outside winMutex.
        struct WinExitGuard {
            std::shared_ptr<State> st;
            ~WinExitGuard() noexcept {
                ScopedWinHandle toClose;
                {
                    std::lock_guard<std::mutex> lock(st->winMutex);
                    st->winInitDone = true;
                    st->winInRead = false;
                    st->winExited = true;
                    toClose = std::move(st->winThreadHandle);
                }
                st->winCv.notify_all();
            }
            WinExitGuard(const WinExitGuard&) = delete;
            WinExitGuard& operator=(const WinExitGuard&) = delete;
        } exitGuard{state};
#endif
        try {
#if JUCE_WINDOWS
            HANDLE dupThread = nullptr;
            if (!::DuplicateHandle(::GetCurrentProcess(), ::GetCurrentThread(),
                                   ::GetCurrentProcess(), &dupThread, 0, FALSE, DUPLICATE_SAME_ACCESS)) {
                {
                    std::lock_guard<std::mutex> lock(state->winMutex);
                    state->winInitOk = false;
                    state->winInitDone = true;
                }
                state->winCv.notify_all();
                return;
            }
            HANDLE stdinHandle = INVALID_HANDLE_VALUE;
            {
                std::lock_guard<std::mutex> lock(state->winMutex);
                state->winThreadHandle.reset(dupThread);
                stdinHandle = state->winStdinHandle;
                state->winInitOk = true;
                state->winInitDone = true;
            }
            state->winCv.notify_all();
#else
            bool wakeUsable = state->wakeRead.valid();
#endif
            std::array<char, 65536> chunk{};
            std::string line;
            bool discardingOversized = false;
            var oversizedId;

            while (!state->stop.load(std::memory_order_acquire)) {
                std::ptrdiff_t bytesRead = 0;
#if JUCE_WINDOWS
                if (stdinHandle == INVALID_HANDLE_VALUE || stdinHandle == nullptr) {
                    break;
                }
                {
                    std::lock_guard<std::mutex> lock(state->winMutex);
                    if (state->stop.load(std::memory_order_acquire)) break;
                    state->winInRead = true;
                }
                DWORD readCount = 0;
                const BOOL ok = ::ReadFile(stdinHandle, chunk.data(), static_cast<DWORD>(chunk.size()), &readCount, nullptr);
                const DWORD err = ok ? ERROR_SUCCESS : ::GetLastError();
                {
                    std::lock_guard<std::mutex> lock(state->winMutex);
                    state->winInRead = false;
                }
                if (!ok) {
                    if (err == ERROR_BROKEN_PIPE || err == ERROR_HANDLE_EOF) {
                        // Route normal Windows pipe closure through the same trailing-line EOF path as POSIX.
                        bytesRead = 0;
                    } else {
                        break;
                    }
                } else {
                    bytesRead = static_cast<std::ptrdiff_t>(readCount);
                }
#else
                pollfd pfds[2]{};
                pfds[0].fd = STDIN_FILENO;
                pfds[0].events = POLLIN;
                pfds[1].fd = state->wakeRead.get();
                pfds[1].events = POLLIN;
                const nfds_t nfds = wakeUsable ? 2u : 1u;
                // Never wait indefinitely without a valid wake pipe (ASTRA-R3-OTH-30).
                const int timeoutMs = wakeUsable ? -1 : kFallbackPollTimeoutMs;
                const int ready = ::poll(pfds, nfds, timeoutMs);
                if (ready < 0) {
                    if (errno == EINTR) continue;
                    break;
                }
                if (ready == 0) {
                    continue;
                }
                if (state->stop.load(std::memory_order_acquire)) {
                    break;
                }
                if (nfds == 2u) {
                    if (hasAnyPollFlag(pfds[1].revents, static_cast<unsigned>(POLLIN))) {
                        drainWakePipe(state->wakeRead);
                        if (state->stop.load(std::memory_order_acquire)) {
                            break;
                        }
                    }
                    if (hasAnyPollFlag(pfds[1].revents, kPollErrorMask)) {
                        wakeUsable = false;
                    }
                }
                if (!hasAnyPollFlag(pfds[0].revents, kPollReadMask)) {
                    continue;
                }
                do {
                    bytesRead = static_cast<std::ptrdiff_t>(::read(STDIN_FILENO, chunk.data(), chunk.size()));
                } while (bytesRead < 0 && errno == EINTR);
                if (bytesRead < 0) break;
#endif
                if (bytesRead == 0) {
                    // EOF: process any trailing unterminated line before stopping dispatch loop.
                    if (discardingOversized) {
                        state->writer->fail(oversizedId, "Request line exceeds maximum size");
                    } else if (!line.empty()) {
                        quitDispatched = dispatchLine(state, line);
                    }
                    break;
                }

                const char* ptr = chunk.data();
                const char* const end = ptr + bytesRead;
                while (ptr < end && !state->stop.load(std::memory_order_acquire)) {
                    const void* nlVoid = std::memchr(ptr, '\n', static_cast<std::size_t>(end - ptr));
                    const char* const segEnd = nlVoid != nullptr ? static_cast<const char*>(nlVoid) : end;
                    const std::size_t segLen = static_cast<std::size_t>(segEnd - ptr);

                    if (!discardingOversized) {
                        if (line.size() + segLen >= kMaxStdinLineBytes) {
                            // Extract any leading request id before releasing memory immediately.
                            if (line.size() < 512u) {
                                const std::size_t need = std::min<std::size_t>(segLen, 512u - line.size());
                                line.append(ptr, need);
                            }
                            oversizedId = extractLeadingRequestId(line);
                            discardingOversized = true;
                            shrinkIfLarge(line);
                        } else {
                            line.append(ptr, segLen);
                        }
                    }

                    if (nlVoid != nullptr) {
                        if (discardingOversized) {
                            state->writer->fail(oversizedId, "Request line exceeds maximum size");
                            discardingOversized = false;
                            oversizedId = var();
                        } else if (dispatchLine(state, line)) {
                            quitDispatched = true;
                            break;
                        }
                        ptr = segEnd + 1;
                    } else {
                        ptr = end;
                    }
                }
                if (quitDispatched) break;
            }
        } catch (const std::exception& e) {
            (void)std::fprintf(stderr, "NodeToolVstHost: unhandled stdin reader exception: %s\n", e.what());
        } catch (...) {
            (void)std::fputs("NodeToolVstHost: unhandled unknown stdin reader exception\n", stderr);
        }

        if (!quitDispatched && !state->stop.load(std::memory_order_acquire)) {
            requestDispatchStopNoThrow();
        }
    }

    // Shared between StdinReader and `thread_` so `thread_` never captures raw `this` (Rules 1 and 12).
    std::shared_ptr<State> state_ = std::make_shared<State>();
    bool started_ = false;
    std::thread thread_;
};

#if !JUCE_WINDOWS
[[nodiscard]] bool isValidStdoutFd() noexcept {
    struct stat st{};
    if (::fstat(STDOUT_FILENO, &st) != 0) {
        return false;
    }
    const bool supportedType =
        S_ISFIFO(st.st_mode) || S_ISSOCK(st.st_mode) || S_ISREG(st.st_mode) || S_ISCHR(st.st_mode);
    if (!supportedType) {
        return false;
    }
    return ::fcntl(STDOUT_FILENO, F_GETFL, 0) != -1;
}
#endif

} // namespace

int main(int argc, char** argv) {
#if !JUCE_WINDOWS
    std::signal(SIGPIPE, SIG_IGN);
    // Validate fd 1 before macOS/JUCE GUI initialization so X11/run-loop setup on Linux
    // cannot claim a closed STDOUT_FILENO before StdoutWriter::start() inspects it.
    if (!isValidStdoutFd()) {
        (void)std::fputs("NodeToolVstHost: invalid or closed stdout\n", stderr);
        return 1;
    }
#endif
#if JUCE_MAC
    initialiseMacApplication();
#endif
    ScopedJuceInitialiser_GUI init;
    if (argc == 4 && String(argv[1]) == "--scan") {
        ScannerParentWatch parent{String(argv[3])};
        const auto req = JSON::parse(String(argv[2]));
        if (!req.isObject()) { return 1; }
        const auto result = scanResult(req);
        std::cout << '\n' << SCAN_RESULT_PREFIX << JSON::toString(result, true) << std::endl;
        return std::cout.good() ? 0 : 1;
    }

    // Shared across Host, RenderPool workers, and StdinReader for serialized non-blocking stdout emission.
    auto writer = std::make_shared<StdoutWriter>();
    // Shared with main() so async message-thread callbacks hold std::weak_ptr<Host>.
    auto host = std::make_shared<Host>(writer);
    // Shared with writer/host shutdown callbacks via std::weak_ptr<StdinReader>.
    auto reader = std::make_shared<StdinReader>(host, writer);
    const std::weak_ptr<StdinReader> weakReader = reader;

    writer->setOnError([weakReader] {
        if (const auto r = weakReader.lock()) {
            r->requestStop();
        }
        if (MessageManager::getInstanceWithoutCreating() != nullptr) {
            MessageManager::callAsync([] {
                if (auto* mm = MessageManager::getInstanceWithoutCreating()) {
                    mm->stopDispatchLoop();
                }
            });
        }
    });
    host->setOnQuit([weakReader] {
        if (const auto r = weakReader.lock()) {
            r->requestStop();
        }
        if (auto* mm = MessageManager::getInstanceWithoutCreating()) {
            mm->stopDispatchLoop();
        }
    });

    if (!writer->start()) {
        (void)std::fputs("NodeToolVstHost: failed to initialize stdout writer\n", stderr);
        host->shutdown();
        host.reset();
        writer.reset();
        reader.reset();
        return 1;
    }
    if (!reader->start()) {
        (void)std::fputs("NodeToolVstHost: failed to initialize stdin reader\n", stderr);
        host->shutdown();
        host.reset();
        if (!writer->shutdown()) {
            std::_Exit(1);
        }
        writer.reset();
        reader.reset();
        return 1;
    }
    MessageManager::getInstance()->runDispatchLoop();

    // Ordered teardown while ScopedJuceInitialiser_GUI is still alive:
    // 1. Stop & join stdin reader so no more requests are posted.
    // 2. Shut down Host (cancels recordings, joins RenderPool workers & ScanJobs,
    //    shuts down ScanProcessReaper, stops LiveSessions, destroys editors & plug-in instances).
    // 3. Destroy Host (all weak_ptr<Host> expire).
    // 4. Flush (with one shared drain deadline + Windows terminal cancel deadline) & join StdoutWriter.
    // 5. If a blocked Windows synchronous I/O thread hit its terminal deadline and detached, exit
    //    immediately via std::_Exit(1) while detached threads safely retain shared_ptr<State>.
    const bool readerClean = reader->stopAndJoin();
    host->shutdown();
    host.reset();
    const bool writerClean = writer->shutdown();
    if (!readerClean || !writerClean) {
        std::_Exit(1);
    }
    writer.reset();
    reader.reset();
    return 0;
}
