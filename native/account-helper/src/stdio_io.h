// Framed stdin/stdout transport primitives for nodetool-account-helper.
//
// Provides transactional POSIX wake pipes, bounded non-blocking stdout writing
// with explicit overflow/broken-pipe teardown, cancellable Windows stdin/stdout
// teardown without missed-cancellation windows, and bounded-memory stdin line
// framing.
#pragma once

#include <nlohmann/json.hpp>

#include <algorithm>
#include <array>
#include <atomic>
#include <cerrno>
#include <chrono>
#include <condition_variable>
#include <cstdio>
#include <cstring>
#include <deque>
#include <functional>
#include <limits>
#include <memory>
#include <mutex>
#include <string>
#include <string_view>
#include <system_error>
#include <thread>
#include <utility>

#ifdef _WIN32
#ifndef NOMINMAX
#define NOMINMAX
#endif
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>
#else
#include <fcntl.h>
#include <poll.h>
#include <sys/stat.h>
#include <unistd.h>
#endif

namespace nodetool::account_helper {

// A line longer than this is not a message of the protocol and is dropped
// without buffering the rest of the line in memory.
inline constexpr size_t kMaxLineBytes = size_t{1} << 20U;
// Shrink the reusable stdin line buffer whenever a valid line grows past this.
inline constexpr size_t kLineShrinkThreshold = size_t{64} * 1024;
inline constexpr size_t kStdinChunkBytes = size_t{64} * 1024;

// Bounded stdout writer queue limits. Exceeding either triggers broken-pipe
// teardown instead of silently dropping protocol replies.
inline constexpr size_t kMaxQueuedStdoutMessages = 4096;
inline constexpr size_t kMaxQueuedStdoutBytes = size_t{4} * 1024 * 1024;
inline constexpr size_t kStdoutCoalesceBytes = size_t{64} * 1024;
inline constexpr std::chrono::milliseconds kStdoutDrainTimeout{200};
// Bounded poll interval when a POSIX wake pipe could not be initialized.
inline constexpr int kFallbackPollTimeoutMs = 50;

#ifdef _WIN32
inline constexpr size_t kWinWriteChunkBytes = size_t{4} * 1024;
inline constexpr std::chrono::milliseconds kWinCancelRetryInterval{5};
// Hard terminal deadline after drainDeadline for Windows stdout cancellation
// retries to unblock an outstanding synchronous WriteFile().
inline constexpr std::chrono::milliseconds kWinStdoutCancelTimeout{500};

// Move-only RAII owner for one Win32 HANDLE.
//
// Thread affinity: single-owner move-only handle; concurrent calls on the
// underlying Win32 handle follow Win32 synchronization rules.
class UniqueWinHandle {
public:
  UniqueWinHandle() = default;
  explicit UniqueWinHandle(HANDLE handle) : handle_(handle) {}
  UniqueWinHandle(UniqueWinHandle&& other) noexcept : handle_(other.handle_) { other.handle_ = nullptr; }
  UniqueWinHandle& operator=(UniqueWinHandle&& other) noexcept {
    if (this != &other) {
      reset();
      handle_ = other.handle_;
      other.handle_ = nullptr;
    }
    return *this;
  }
  UniqueWinHandle(const UniqueWinHandle&) = delete;
  UniqueWinHandle& operator=(const UniqueWinHandle&) = delete;
  ~UniqueWinHandle() { reset(); }

  HANDLE get() const { return handle_; }
  bool valid() const { return handle_ != nullptr && handle_ != INVALID_HANDLE_VALUE; }
  void reset(HANDLE next = nullptr) {
    if (valid()) {
      CloseHandle(handle_);
    }
    handle_ = next;
  }

private:
  HANDLE handle_ = nullptr;
};

// Synchronized cancellation controller for blocking synchronous ReadFile() on
// Windows stdin. Establishes both the duplicated reader thread handle and the
// parked retry worker thread at construction before any blocking read starts,
// so requestCancel() never spawns a thread and never falls back to a one-shot
// cancellation that could miss ReadFile().
//
// Thread affinity: thread-safe. callback()/requestCancel()/cancelled() may run
// on any thread; construction, ready(), markReaderExited(), and destruction
// run on the stdin reader thread (main()).
class WinStdinCanceller {
public:
  WinStdinCanceller() : state_(std::make_shared<State>()) {
    HANDLE in = GetStdHandle(STD_INPUT_HANDLE);
    if (in == nullptr || in == INVALID_HANDLE_VALUE) {
      return;
    }
    HANDLE dup = nullptr;
    if (!DuplicateHandle(GetCurrentProcess(), GetCurrentThread(), GetCurrentProcess(), &dup,
                         THREAD_TERMINATE | SYNCHRONIZE, FALSE, 0)) {
      return;
    }
    state_->inHandle = in;
    state_->readerThread.reset(dup);
    try {
      cancelThread_ = std::thread([state = state_] { runCancelLoop(state); });
      ready_ = true;
    } catch (...) {
      state_->readerThread.reset();
      ready_ = false;
    }
  }
  WinStdinCanceller(const WinStdinCanceller&) = delete;
  WinStdinCanceller& operator=(const WinStdinCanceller&) = delete;
  ~WinStdinCanceller() { markReaderExited(); }

  // True iff both the stdin/reader handles and the cancellation retry thread
  // initialized cleanly. Callers must not enter blocking ReadFile() unless
  // ready() is true.
  bool ready() const noexcept { return ready_; }

  // Non-blocking callback suitable for StdoutWriter's onBroken hook. Captures
  // state_ weakly so it never holds raw `this` across threads (Rule 12).
  std::function<void()> callback() const {
    std::weak_ptr<State> weak = state_;
    return [weak] {
      if (const auto state = weak.lock()) {
        requestCancel(state);
      }
    };
  }

  void requestCancel() noexcept { requestCancel(state_); }

  bool cancelled() const {
    const std::lock_guard lock(state_->mutex);
    return state_->cancelRequested;
  }

  // Marks that the stdin reader loop has exited and joins the pre-started
  // cancel retry thread so no CancelSynchronousIo can land on later I/O.
  void markReaderExited() noexcept {
    {
      const std::lock_guard lock(state_->mutex);
      state_->readerExited = true;
    }
    state_->cv.notify_all();
    if (cancelThread_.joinable()) {
      cancelThread_.join();
    }
  }

private:
  // Thread affinity: thread-safe. `mutex` guards `cancelRequested` and
  // `readerExited`. `inHandle` and `readerThread` are immutable once
  // `cancelThread_` starts and closed in ~State() after join.
  struct State {
    std::mutex mutex;
    std::condition_variable cv;
    HANDLE inHandle = INVALID_HANDLE_VALUE;
    UniqueWinHandle readerThread;
    bool cancelRequested = false;
    bool readerExited = false;
  };

  static void cancelOnce(HANDLE inHandle, HANDLE readerThread) noexcept {
    if (inHandle != nullptr && inHandle != INVALID_HANDLE_VALUE) {
      (void)CancelIoEx(inHandle, nullptr);
    }
    if (readerThread != nullptr && readerThread != INVALID_HANDLE_VALUE) {
      (void)CancelSynchronousIo(readerThread);
    }
  }

  static void runCancelLoop(const std::shared_ptr<State>& state) noexcept {
    try {
      std::unique_lock lock(state->mutex);
      state->cv.wait(lock, [&state] { return state->cancelRequested || state->readerExited; });
      while (!state->readerExited) {
        HANDLE inHandle = state->inHandle;
        HANDLE threadHandle = state->readerThread.get();
        lock.unlock();
        cancelOnce(inHandle, threadHandle);
        lock.lock();
        state->cv.wait_for(lock, kWinCancelRetryInterval, [&state] { return state->readerExited; });
      }
    } catch (...) {
      std::fputs("nodetool-account-helper: Windows stdin cancel loop failed\n", stderr);
    }
  }

  static void requestCancel(const std::shared_ptr<State>& state) noexcept {
    try {
      {
        const std::lock_guard lock(state->mutex);
        state->cancelRequested = true;
      }
      state->cv.notify_all();
    } catch (...) {
      std::fputs("nodetool-account-helper: Windows stdin cancel request failed\n", stderr);
    }
  }

  // Shared between WinStdinCanceller, weak onBroken callbacks, and the
  // pre-started cancel retry thread so no raw `this` crosses threads (Rule 12).
  std::shared_ptr<State> state_;
  std::thread cancelThread_;
  bool ready_ = false;
};
#else
constexpr int addFlag(int current, int flag) {
  return static_cast<int>(static_cast<unsigned int>(current) | static_cast<unsigned int>(flag));
}

constexpr bool hasPollEvent(short revents, unsigned int mask) {
  return (static_cast<unsigned int>(revents) & mask) != 0U;
}

// RAII owner for one POSIX file descriptor.
//
// Thread affinity: one owner moves or destroys it; concurrent reads/writes
// follow POSIX fd semantics.
class UniqueFd {
public:
  UniqueFd() = default;
  explicit UniqueFd(int fd) : fd_(fd) {}
  UniqueFd(UniqueFd&& other) noexcept : fd_(other.fd_) { other.fd_ = -1; }
  UniqueFd& operator=(UniqueFd&& other) noexcept {
    if (this != &other) {
      reset();
      fd_ = other.fd_;
      other.fd_ = -1;
    }
    return *this;
  }
  UniqueFd(const UniqueFd&) = delete;
  UniqueFd& operator=(const UniqueFd&) = delete;
  ~UniqueFd() { reset(); }

  int get() const { return fd_; }
  bool valid() const { return fd_ >= 0; }
  void reset() {
    if (fd_ >= 0) {
      ::close(fd_);
      fd_ = -1;
    }
  }

private:
  int fd_ = -1;
};

// Self-pipe used to interrupt a thread blocked in poll(). Initialization is
// transactional: if pipe() or configuring FD_CLOEXEC/O_NONBLOCK fails on
// either end, both descriptors are closed and valid() returns false.
//
// Thread affinity: thread-safe after construction. signal() may be called from
// any thread while the owning thread polls readFd() and calls drain().
class WakePipe {
public:
  // Constructs an empty (invalid) WakePipe. Use create() to allocate OS fds.
  WakePipe() = default;
  WakePipe(WakePipe&&) noexcept = default;
  WakePipe& operator=(WakePipe&&) noexcept = default;
  WakePipe(const WakePipe&) = delete;
  WakePipe& operator=(const WakePipe&) = delete;
  ~WakePipe() = default;

  template <typename PipeFn, typename FcntlFn>
  static WakePipe createWithHooks(PipeFn&& makePipe, FcntlFn&& callFcntl) {
    std::array<int, 2> fds{-1, -1};
    if (makePipe(fds.data()) != 0) {
      return {};
    }
    UniqueFd readEnd(fds[0]);
    UniqueFd writeEnd(fds[1]);
    const auto configure = [&](int fd) -> bool {
      const int fdFlags = callFcntl(fd, F_GETFD, 0);
      if (fdFlags < 0 || callFcntl(fd, F_SETFD, addFlag(fdFlags, FD_CLOEXEC)) != 0) {
        return false;
      }
      const int statusFlags = callFcntl(fd, F_GETFL, 0);
      if (statusFlags < 0 || callFcntl(fd, F_SETFL, addFlag(statusFlags, O_NONBLOCK)) != 0) {
        return false;
      }
      return true;
    };
    if (!configure(readEnd.get()) || !configure(writeEnd.get())) {
      // UniqueFd closes both ends on return.
      return {};
    }
    return WakePipe(std::move(readEnd), std::move(writeEnd));
  }

  static WakePipe create() {
    return createWithHooks([](int* fds) { return ::pipe(fds); },
                           [](int fd, int cmd, int arg) {
                             if (cmd == F_GETFD || cmd == F_GETFL) {
                               return ::fcntl(fd, cmd);
                             }
                             return ::fcntl(fd, cmd, arg);
                           });
  }

  bool valid() const { return read_.valid() && write_.valid(); }
  int readFd() const { return valid() ? read_.get() : -1; }

  void signal() const {
    if (!valid()) {
      return;
    }
    const char byte = 1;
    while (::write(write_.get(), &byte, 1) < 0) {
      if (errno == EINTR) {
        continue;
      }
      break;
    }
  }

  void drain() const {
    if (!valid()) {
      return;
    }
    std::array<char, 64> buf{};
    for (;;) {
      const ssize_t n = ::read(read_.get(), buf.data(), buf.size());
      if (n > 0) {
        continue;
      }
      if (n < 0 && errno == EINTR) {
        continue;
      }
      break;
    }
  }

private:
  WakePipe(UniqueFd readEnd, UniqueFd writeEnd) : read_(std::move(readEnd)), write_(std::move(writeEnd)) {}

  UniqueFd read_;
  UniqueFd write_;
};
#endif

// Dedicated bounded stdout writer thread so blocking pipe writes never stall
// the stdin reader or worker threads, broken or overflowing stdout triggers
// orderly teardown instead of SIGPIPE or silent message loss, and shutdown is
// bounded on both POSIX and Windows.
//
// Setup is transactional:
// - POSIX requires `fstat()` to succeed and pipes, sockets, and character
//   devices to configure `O_NONBLOCK` successfully; otherwise `ready()` is
//   false, `broken()` is true, and no blocking writer thread is started.
// - Windows requires a valid stdout handle and a duplicated writer thread
//   handle before `ready()` becomes true and writes are accepted. Shutdown
//   enforces one absolute drain deadline across the queue plus one hard
//   terminal cancellation deadline (`kWinStdoutCancelTimeout`); if the kernel
//   still refuses to unblock `WriteFile()` past that terminal deadline, the
//   writer thread is detached with its `shared_ptr<State>` and stack buffer
//   kept alive until I/O finishes and `stopAndDrain()` returns false so main()
//   can fast-exit instead of hanging indefinitely.
//
// Thread affinity: thread-safe. ready(), emit(), emitter(), and broken() may
// be called from any thread. stopAndDrain() and the destructor run on the
// owning thread (main()).
//
// Ownership: owns `writerThread_` (joined in stopAndDrain() / destructor
// unless the Windows terminal cancellation deadline expires, in which case
// `writerThread_` is detached and keeps its `shared_ptr<State>` alive until
// completion) and shares `state_` with `writerThread_` and weak `emitter()`
// callbacks so no raw `this` pointer crosses threads (Rule 12).
class StdoutWriter {
public:
  struct HooksTag {};

  explicit StdoutWriter(std::function<void()> onBroken)
      : StdoutWriter(
#ifndef _WIN32
            STDOUT_FILENO, WakePipe::create(),
#endif
            kMaxQueuedStdoutMessages, kMaxQueuedStdoutBytes, std::move(onBroken)) {
  }

#ifndef _WIN32
  StdoutWriter(int outFd, WakePipe stopPipe, size_t maxMessages, size_t maxBytes, std::function<void()> onBroken)
      : StdoutWriter(
            HooksTag{}, outFd, std::move(stopPipe), maxMessages, maxBytes, std::move(onBroken),
            [](int fd, struct stat* st) { return ::fstat(fd, st); },
            [](int fd, int cmd, int arg) {
              if (cmd == F_GETFL) {
                return ::fcntl(fd, cmd);
              }
              return ::fcntl(fd, cmd, arg);
            }) {}

  template <typename FstatFn, typename FcntlFn>
  StdoutWriter(HooksTag, int outFd, WakePipe stopPipe, size_t maxMessages, size_t maxBytes,
               std::function<void()> onBroken, FstatFn&& callFstat, FcntlFn&& callFcntl)
      : state_(std::make_shared<State>(outFd, std::move(stopPipe), maxMessages, maxBytes, std::move(onBroken))) {
    const OutputMode mode = configureOutputFd(state_->outFd, callFstat, callFcntl);
    if (mode == OutputMode::Failed) {
      state_->broken.store(true, std::memory_order_release);
      state_->ready.store(false, std::memory_order_release);
      return;
    }
    state_->nonBlocking = (mode == OutputMode::NonBlockingStream);
    try {
      writerThread_ = std::thread([state = state_] { run(state); });
      state_->ready.store(true, std::memory_order_release);
    } catch (...) {
      state_->broken.store(true, std::memory_order_release);
      state_->ready.store(false, std::memory_order_release);
    }
  }
#else
  StdoutWriter(size_t maxMessages, size_t maxBytes, std::function<void()> onBroken)
      : state_(std::make_shared<State>(maxMessages, maxBytes, std::move(onBroken))) {
    HANDLE out = GetStdHandle(STD_OUTPUT_HANDLE);
    if (out == nullptr || out == INVALID_HANDLE_VALUE) {
      state_->broken.store(true, std::memory_order_release);
      state_->ready.store(false, std::memory_order_release);
      return;
    }
    state_->outHandle = out;
    try {
      writerThread_ = std::thread([state = state_] { run(state); });
    } catch (...) {
      state_->broken.store(true, std::memory_order_release);
      state_->ready.store(false, std::memory_order_release);
      return;
    }
    bool initOk = false;
    {
      std::unique_lock lock(state_->mutex);
      state_->exitCv.wait(lock, [&state = *state_] { return state.initDone; });
      initOk = state_->initSucceeded;
    }
    if (!initOk) {
      if (writerThread_.joinable()) {
        writerThread_.join();
      }
      state_->broken.store(true, std::memory_order_release);
      state_->ready.store(false, std::memory_order_release);
      return;
    }
    state_->ready.store(true, std::memory_order_release);
  }
#endif

  StdoutWriter(const StdoutWriter&) = delete;
  StdoutWriter& operator=(const StdoutWriter&) = delete;

  ~StdoutWriter() { (void)stopAndDrain(kStdoutDrainTimeout); }

  bool ready() const noexcept { return state_->ready.load(std::memory_order_acquire); }

  // Enqueues one JSON line for output. Returns false if not ready, on broken
  // pipe, shutdown, or queue overflow. Queue overflow triggers broken-pipe
  // teardown so no protocol reply is ever silently discarded.
  [[nodiscard]] bool emit(const nlohmann::json& message) const { return emitState(*state_, message); }

  // Returns an Emit callback holding a weak reference to `state_` so cross-
  // thread emitters never capture raw `this` (Rule 12).
  std::function<bool(const nlohmann::json&)> emitter() const {
    std::weak_ptr<State> weak = state_;
    return [weak](const nlohmann::json& message) {
      if (const auto state = weak.lock()) {
        return emitState(*state, message);
      }
      return false;
    };
  }

  bool broken() const { return state_->broken.load(std::memory_order_acquire); }

  // Stops accepting writes and drains up to `timeout` (one absolute deadline
  // across the entire queue). Returns true when the writer thread exited and
  // was joined; returns false only on Windows if an un-cancellable kernel
  // WriteFile() still refused to return past the hard terminal cancel bound.
  bool stopAndDrain(std::chrono::milliseconds timeout
#ifdef _WIN32
                    ,
                    std::chrono::milliseconds cancelTimeout = kWinStdoutCancelTimeout
#endif
  ) {
    if (stopped_) {
      return !shutdownTimedOut_;
    }
    stopped_ = true;
    if (!writerThread_.joinable()) {
      const std::lock_guard lock(state_->mutex);
      state_->stopping = true;
      return true;
    }
    const auto now = std::chrono::steady_clock::now();
    const bool alreadyBroken = state_->broken.load(std::memory_order_acquire);
#ifdef _WIN32
    std::chrono::steady_clock::time_point deadline;
    {
      const std::lock_guard lock(state_->mutex);
      if (!state_->stopping) {
        state_->stopping = true;
        state_->drainDeadline = alreadyBroken ? now : (now + timeout);
      }
      if (alreadyBroken) {
        state_->abortWrite = true;
      }
      deadline = state_->drainDeadline;
    }
    state_->cv.notify_all();
    bool exitedCleanly = false;
    {
      std::unique_lock lock(state_->mutex);
      exitedCleanly = state_->exitCv.wait_until(lock, deadline, [&state = *state_] { return state.writerExited; });
      if (!exitedCleanly) {
        state_->abortWrite = true;
        state_->cv.notify_all();
        const auto hardDeadline = std::chrono::steady_clock::now() + cancelTimeout;
        HANDLE out = state_->outHandle;
        while (!state_->writerExited) {
          const auto tickNow = std::chrono::steady_clock::now();
          if (tickNow >= hardDeadline) {
            break;
          }
          HANDLE threadHandle = state_->writerThreadHandle.get();
          lock.unlock();
          DWORD ioErr = ERROR_INVALID_HANDLE;
          const bool ioOk = (out != nullptr && out != INVALID_HANDLE_VALUE) && CancelIoEx(out, nullptr) != FALSE;
          if (!ioOk && out != nullptr && out != INVALID_HANDLE_VALUE) {
            ioErr = GetLastError();
          }
          DWORD syncErr = ERROR_INVALID_HANDLE;
          const bool syncOk = (threadHandle != nullptr && threadHandle != INVALID_HANDLE_VALUE) &&
                              CancelSynchronousIo(threadHandle) != FALSE;
          if (!syncOk && threadHandle != nullptr && threadHandle != INVALID_HANDLE_VALUE) {
            syncErr = GetLastError();
          }
          const bool retryable = ioOk || syncOk || ioErr == ERROR_NOT_FOUND || syncErr == ERROR_NOT_FOUND;
          lock.lock();
          if (state_->writerExited) {
            break;
          }
          if (!retryable) {
            std::fprintf(stderr,
                         "nodetool-account-helper: stdout cancel failed (CancelIoEx=%lu, CancelSynchronousIo=%lu)\n",
                         static_cast<unsigned long>(ioErr), static_cast<unsigned long>(syncErr));
            const auto grace = std::min(std::chrono::steady_clock::now() + std::chrono::milliseconds(20), hardDeadline);
            (void)state_->exitCv.wait_until(lock, grace, [&state = *state_] { return state.writerExited; });
            break;
          }
          const auto nextTick = std::min(std::chrono::steady_clock::now() + kWinCancelRetryInterval, hardDeadline);
          (void)state_->exitCv.wait_until(lock, nextTick, [&state = *state_] { return state.writerExited; });
        }
        exitedCleanly = state_->writerExited;
      }
    }
    if (exitedCleanly) {
      writerThread_.join();
      return true;
    }
    // Terminal deadline exceeded: detach writerThread_ rather than hanging in
    // join() or unsafely terminating the thread while WriteFile() owns its
    // stack buffer. writerThread_ retains shared_ptr<State> and its stack
    // batch buffer until the kernel completes the operation, and stopping==true
    // suppresses onBroken.
    state_->broken.store(true, std::memory_order_release);
    shutdownTimedOut_ = true;
    writerThread_.detach();
    return false;
#else
    {
      const std::lock_guard lock(state_->mutex);
      if (!state_->stopping) {
        state_->stopping = true;
        state_->drainDeadline = alreadyBroken ? now : (now + timeout);
      }
    }
    state_->cv.notify_all();
    state_->stopPipe.signal();
    writerThread_.join();
    return true;
#endif
  }

private:
#ifndef _WIN32
  enum class OutputMode { Failed, NonBlockingStream, RegularFile };

  template <typename FstatFn, typename FcntlFn>
  static OutputMode configureOutputFd(int outFd, FstatFn&& callFstat, FcntlFn&& callFcntl) {
    struct stat st{};
    if (callFstat(outFd, &st) != 0) {
      return OutputMode::Failed;
    }
    if (S_ISREG(st.st_mode)) {
      return OutputMode::RegularFile;
    }
    if (S_ISFIFO(st.st_mode) || S_ISSOCK(st.st_mode) || S_ISCHR(st.st_mode)) {
      const int flags = callFcntl(outFd, F_GETFL, 0);
      if (flags < 0 || callFcntl(outFd, F_SETFL, addFlag(flags, O_NONBLOCK)) != 0) {
        return OutputMode::Failed;
      }
      const int verified = callFcntl(outFd, F_GETFL, 0);
      if (verified < 0 || (static_cast<unsigned int>(verified) & static_cast<unsigned int>(O_NONBLOCK)) == 0U) {
        return OutputMode::Failed;
      }
      return OutputMode::NonBlockingStream;
    }
    return OutputMode::Failed;
  }
#endif

  // Shared state between StdoutWriter on main(), writerThread_, and weak
  // emitter() callbacks.
  //
  // Thread affinity: thread-safe. `mutex` guards `queue`, `queuedBytes`,
  // `stopping`, `drainDeadline` (and on Windows: `abortWrite`, `initDone`,
  // `initSucceeded`, `writerExited`, `writerThreadHandle`). `ready` and
  // `broken` are atomics. `onBroken`, `maxMessages`, `maxBytes`, `outFd`/
  // `outHandle`, `nonBlocking`, and `stopPipe` are immutable once
  // `writerThread_` enters its write loop.
  struct State {
#ifndef _WIN32
    State(int fd, WakePipe pipe, size_t maxMsgs, size_t maxB, std::function<void()> brokenCb)
        : onBroken(std::move(brokenCb)), maxMessages(maxMsgs), maxBytes(maxB), outFd(fd), stopPipe(std::move(pipe)) {}
#else
    State(size_t maxMsgs, size_t maxB, std::function<void()> brokenCb)
        : onBroken(std::move(brokenCb)), maxMessages(maxMsgs), maxBytes(maxB) {}
#endif

    const std::function<void()> onBroken;
    const size_t maxMessages = kMaxQueuedStdoutMessages;
    const size_t maxBytes = kMaxQueuedStdoutBytes;
    std::atomic<bool> ready{false};
    std::atomic<bool> broken{false};
#ifndef _WIN32
    int outFd = STDOUT_FILENO;
    bool nonBlocking = false;
    WakePipe stopPipe;
#else
    HANDLE outHandle = INVALID_HANDLE_VALUE;
#endif
    std::mutex mutex;
    std::condition_variable cv;
    std::deque<std::string> queue;
    size_t queuedBytes = 0;
    bool stopping = false;
    std::chrono::steady_clock::time_point drainDeadline{};
#ifdef _WIN32
    std::condition_variable exitCv;
    UniqueWinHandle writerThreadHandle;
    bool initDone = false;
    bool initSucceeded = false;
    bool abortWrite = false;
    bool writerExited = false;
#endif
  };

  static bool drainDeadlineExpired(State& state) {
    const std::lock_guard lock(state.mutex);
    return state.stopping && std::chrono::steady_clock::now() >= state.drainDeadline;
  }

  static bool emitState(State& state, const nlohmann::json& message) {
    if (!state.ready.load(std::memory_order_acquire) || state.broken.load(std::memory_order_acquire)) {
      return false;
    }
    std::string line = message.dump(-1, ' ', false, nlohmann::json::error_handler_t::replace);
    line.push_back('\n');
    bool overflow = false;
    {
      const std::lock_guard lock(state.mutex);
      if (state.stopping || state.broken.load(std::memory_order_relaxed)) {
        return false;
      }
      if (state.queue.size() >= state.maxMessages || state.queuedBytes + line.size() > state.maxBytes) {
        overflow = true;
      } else {
        state.queuedBytes += line.size();
        state.queue.push_back(std::move(line));
      }
    }
    if (overflow) {
      markBroken(state);
      return false;
    }
    state.cv.notify_one();
    return true;
  }

  static void markBroken(State& state) noexcept {
    const bool first = !state.broken.exchange(true, std::memory_order_acq_rel);
    bool invokeCallback = false;
    try {
      {
        const std::lock_guard lock(state.mutex);
        state.queue.clear();
        state.queuedBytes = 0;
#ifdef _WIN32
        state.abortWrite = true;
#endif
        invokeCallback = first && !state.stopping;
      }
      state.cv.notify_all();
#ifndef _WIN32
      state.stopPipe.signal();
#endif
      if (invokeCallback && state.onBroken) {
        state.onBroken();
      }
    } catch (...) {
      std::fputs("nodetool-account-helper: stdout markBroken handler threw\n", stderr);
    }
  }

  static bool writeBatch(State& state, std::string_view data) {
#ifdef _WIN32
    HANDLE out = state.outHandle;
    if (out == nullptr || out == INVALID_HANDLE_VALUE) {
      markBroken(state);
      return false;
    }
    size_t offset = 0;
    while (offset < data.size()) {
      {
        const std::lock_guard lock(state.mutex);
        if (state.abortWrite || state.broken.load(std::memory_order_relaxed) ||
            (state.stopping && std::chrono::steady_clock::now() >= state.drainDeadline)) {
          return false;
        }
      }
      DWORD written = 0;
      const DWORD chunk = static_cast<DWORD>(std::min<size_t>(data.size() - offset, kWinWriteChunkBytes));
      if (!WriteFile(out, data.data() + offset, chunk, &written, nullptr) || written == 0) {
        const DWORD err = GetLastError();
        bool abortedForShutdown = false;
        {
          const std::lock_guard lock(state.mutex);
          abortedForShutdown = state.abortWrite || state.stopping;
        }
        if (err == ERROR_OPERATION_ABORTED && abortedForShutdown) {
          return false;
        }
        markBroken(state);
        return false;
      }
      offset += written;
    }
    return true;
#else
    size_t offset = 0;
    while (offset < data.size()) {
      if (state.broken.load(std::memory_order_acquire) || drainDeadlineExpired(state)) {
        return false;
      }
      const ssize_t n = ::write(state.outFd, data.data() + offset, data.size() - offset);
      if (n > 0) {
        offset += static_cast<size_t>(n);
        continue;
      }
      if (n < 0 && errno == EINTR) {
        continue;
      }
      if (n < 0 && (errno == EAGAIN || errno == EWOULDBLOCK) && state.nonBlocking) {
        for (;;) {
          if (state.broken.load(std::memory_order_acquire)) {
            return false;
          }
          int pollTimeoutMs = state.stopPipe.valid() ? -1 : kFallbackPollTimeoutMs;
          {
            const std::lock_guard lock(state.mutex);
            if (state.stopping) {
              const auto rem = std::chrono::duration_cast<std::chrono::milliseconds>(
                                   state.drainDeadline - std::chrono::steady_clock::now())
                                   .count();
              if (rem <= 0) {
                return false;
              }
              const int remMs = static_cast<int>(std::min<int64_t>(rem, std::numeric_limits<int>::max()));
              pollTimeoutMs = state.stopPipe.valid() ? remMs : std::min(remMs, kFallbackPollTimeoutMs);
            }
          }
          std::array<pollfd, 2> fds{};
          fds[0].fd = state.outFd;
          fds[0].events = POLLOUT;
          nfds_t nfds = 1;
          if (state.stopPipe.valid()) {
            fds[1].fd = state.stopPipe.readFd();
            fds[1].events = POLLIN;
            nfds = 2;
          }
          const int ready = ::poll(fds.data(), nfds, pollTimeoutMs);
          if (ready < 0) {
            if (errno == EINTR) {
              continue;
            }
            markBroken(state);
            return false;
          }
          if (ready == 0) {
            // Either the drain deadline expired or the fallback poll slice
            // elapsed; loop to recheck broken/stopping/drainDeadline.
            continue;
          }
          if (nfds == 2 && fds[1].revents != 0) {
            state.stopPipe.drain();
            continue;
          }
          constexpr unsigned int kErrorEvents =
              static_cast<unsigned int>(POLLERR) | static_cast<unsigned int>(POLLHUP) |
              static_cast<unsigned int>(POLLNVAL);
          if (hasPollEvent(fds[0].revents, kErrorEvents)) {
            markBroken(state);
            return false;
          }
          if (hasPollEvent(fds[0].revents, static_cast<unsigned int>(POLLOUT))) {
            break;
          }
        }
        continue;
      }
      markBroken(state);
      return false;
    }
    return true;
#endif
  }

  static void run(const std::shared_ptr<State>& state) noexcept {
#ifdef _WIN32
    // Thread affinity: stack-scoped to writerThread_.
    struct ExitGuard {
      State& s;
      explicit ExitGuard(State& st) : s(st) {}
      ExitGuard(const ExitGuard&) = delete;
      ExitGuard& operator=(const ExitGuard&) = delete;
      ~ExitGuard() {
        {
          const std::lock_guard lock(s.mutex);
          s.initDone = true;
          s.writerExited = true;
        }
        s.exitCv.notify_all();
      }
    } exitGuard{*state};
    try {
      HANDLE dup = nullptr;
      const bool duplicated = DuplicateHandle(GetCurrentProcess(), GetCurrentThread(), GetCurrentProcess(), &dup,
                                              THREAD_TERMINATE | SYNCHRONIZE, FALSE, 0) != FALSE;
      {
        const std::lock_guard lock(state->mutex);
        if (duplicated) {
          state->writerThreadHandle.reset(dup);
        }
        state->initSucceeded = state->writerThreadHandle.valid();
        state->initDone = true;
      }
      state->exitCv.notify_all();
      if (!duplicated) {
        markBroken(*state);
        return;
      }
    } catch (...) {
      markBroken(*state);
      return;
    }
#endif
    try {
      std::string batch;
      for (;;) {
        batch.clear();
        {
          std::unique_lock lock(state->mutex);
          state->cv.wait(lock, [&state] {
            return !state->queue.empty() || state->stopping || state->broken.load(std::memory_order_relaxed);
          });
          if (state->broken.load(std::memory_order_relaxed)) {
            return;
          }
#ifdef _WIN32
          if (state->abortWrite) {
            return;
          }
#endif
          if (state->stopping && std::chrono::steady_clock::now() >= state->drainDeadline) {
            return;
          }
          if (state->queue.empty()) {
            if (state->stopping) {
              return;
            }
            continue;
          }
          if (state->queue.size() == 1) {
            batch = std::move(state->queue.front());
            state->queuedBytes -= batch.size();
            state->queue.pop_front();
          } else {
            while (!state->queue.empty() &&
                   (batch.empty() || batch.size() + state->queue.front().size() <= kStdoutCoalesceBytes)) {
              batch.append(state->queue.front());
              state->queuedBytes -= state->queue.front().size();
              state->queue.pop_front();
            }
          }
        }
        if (!writeBatch(*state, batch)) {
          return;
        }
        if (batch.capacity() > kStdoutCoalesceBytes * 2) {
          std::string().swap(batch);
        }
      }
    } catch (...) {
      markBroken(*state);
    }
  }

  // Shared between StdoutWriter (main thread), writerThread_, and weak
  // emitter() callbacks so no raw `this` pointer crosses threads (Rule 12).
  std::shared_ptr<State> state_;
  std::thread writerThread_;
  bool stopped_ = false;
  bool shutdownTimedOut_ = false;
};

// Reads newline-delimited frames from stdin using a fixed chunk buffer. Any
// line exceeding `kMaxLineBytes` is discarded without allocating its full
// length, and oversized reusable capacity is released immediately.
//
// Thread affinity: main (stdin reader) thread only.
inline void readStdinLines(const std::function<void(const std::string&)>& onLine,
#ifndef _WIN32
                           const WakePipe& wakePipe,
#else
                           WinStdinCanceller& canceller,
#endif
                           const StdoutWriter& writer
#ifndef _WIN32
                           ,
                           int inFd = STDIN_FILENO
#endif
) {
#ifdef _WIN32
  // Thread affinity: stack-scoped to the stdin reader thread.
  struct ReaderExitGuard {
    WinStdinCanceller& target;
    explicit ReaderExitGuard(WinStdinCanceller& c) : target(c) {}
    ReaderExitGuard(const ReaderExitGuard&) = delete;
    ReaderExitGuard& operator=(const ReaderExitGuard&) = delete;
    ~ReaderExitGuard() { target.markReaderExited(); }
  } exitGuard{canceller};
  if (!canceller.ready() || !writer.ready()) {
    return;
  }
#else
  if (!writer.ready()) {
    return;
  }
#endif

  std::array<char, kStdinChunkBytes> chunk{};
  std::string line;
  bool discarding = false;
  bool cleanEof = false;

  const auto dispatchLine = [&] {
    if (!line.empty() && line.back() == '\r') {
      line.pop_back();
    }
    onLine(line);
    line.clear();
    if (line.capacity() > kLineShrinkThreshold) {
      std::string().swap(line);
    }
  };

  const auto consume = [&](const char* data, size_t size) {
    const char* cursor = data;
    const char* const end = data + size;
    while (cursor < end) {
      const auto* nl = static_cast<const char*>(std::memchr(cursor, '\n', static_cast<size_t>(end - cursor)));
      const size_t segLen = nl != nullptr ? static_cast<size_t>(nl - cursor) : static_cast<size_t>(end - cursor);
      if (!discarding) {
        if (line.size() + segLen > kMaxLineBytes) {
          line.clear();
          if (line.capacity() > kLineShrinkThreshold) {
            std::string().swap(line);
          }
          discarding = (nl == nullptr);
        } else {
          if (line.size() + segLen > line.capacity()) {
            line.reserve(std::min(kMaxLineBytes, std::max(line.size() + segLen, line.capacity() * 2)));
          }
          line.append(cursor, segLen);
          if (nl != nullptr) {
            dispatchLine();
          }
        }
      } else if (nl != nullptr) {
        discarding = false;
      }
      cursor = nl != nullptr ? (nl + 1) : end;
    }
  };

  while (!writer.broken()
#ifdef _WIN32
         && !canceller.cancelled()
#endif
  ) {
#ifdef _WIN32
    DWORD got = 0;
    HANDLE in = GetStdHandle(STD_INPUT_HANDLE);
    if (!ReadFile(in, chunk.data(), static_cast<DWORD>(chunk.size()), &got, nullptr)) {
      const DWORD err = GetLastError();
      if (err == ERROR_BROKEN_PIPE || err == ERROR_HANDLE_EOF) {
        cleanEof = true;
      }
      break;
    }
    if (got == 0) {
      cleanEof = true;
      break;
    }
    consume(chunk.data(), static_cast<size_t>(got));
#else
    std::array<pollfd, 2> fds{};
    fds[0].fd = inFd;
    fds[0].events = POLLIN;
    nfds_t nfds = 1;
    int pollTimeoutMs = kFallbackPollTimeoutMs;
    if (wakePipe.valid()) {
      fds[1].fd = wakePipe.readFd();
      fds[1].events = POLLIN;
      nfds = 2;
      pollTimeoutMs = -1;
    }
    const int ready = ::poll(fds.data(), nfds, pollTimeoutMs);
    if (ready < 0) {
      if (errno == EINTR) {
        continue;
      }
      break;
    }
    if (ready == 0) {
      continue;
    }
    if (nfds == 2 && fds[1].revents != 0) {
      wakePipe.drain();
      if (writer.broken()) {
        break;
      }
    }
    constexpr unsigned int kReadReadyEvents =
        static_cast<unsigned int>(POLLIN) | static_cast<unsigned int>(POLLHUP) |
        static_cast<unsigned int>(POLLERR) | static_cast<unsigned int>(POLLNVAL);
    if (!hasPollEvent(fds[0].revents, kReadReadyEvents)) {
      continue;
    }
    const ssize_t got = ::read(inFd, chunk.data(), chunk.size());
    if (got < 0) {
      if (errno == EINTR) {
        continue;
      }
      break;
    }
    if (got == 0) {
      cleanEof = true;
      break;
    }
    consume(chunk.data(), static_cast<size_t>(got));
#endif
  }

  if (cleanEof && !writer.broken()
#ifdef _WIN32
      && !canceller.cancelled()
#endif
      && !discarding && !line.empty()) {
    dispatchLine();
  }
}

} // namespace nodetool::account_helper
