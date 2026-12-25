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
// Windows stdin. Retries CancelIoEx/CancelSynchronousIo until the reader marks
// exit so a cancel that arrives before ReadFile() starts is never lost.
//
// Thread affinity: thread-safe. callback()/requestCancel() may run on any
// thread; construction, markReaderExited(), and destruction run on the stdin
// reader thread.
class WinStdinCanceller {
public:
  WinStdinCanceller() : state_(std::make_shared<State>()) {
    HANDLE dup = nullptr;
    if (DuplicateHandle(GetCurrentProcess(), GetCurrentThread(), GetCurrentProcess(), &dup,
                        THREAD_TERMINATE | SYNCHRONIZE, FALSE, 0)) {
      state_->readerThread.reset(dup);
    }
  }
  WinStdinCanceller(const WinStdinCanceller&) = delete;
  WinStdinCanceller& operator=(const WinStdinCanceller&) = delete;
  ~WinStdinCanceller() { markReaderExited(); }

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

  void requestCancel() { requestCancel(state_); }

  bool cancelled() const {
    const std::lock_guard lock(state_->mutex);
    return state_->cancelRequested;
  }

  // Marks that the stdin reader loop has exited and joins any active cancel
  // retry thread so no CancelSynchronousIo can land on later shutdown I/O.
  void markReaderExited() {
    std::thread toJoin;
    {
      const std::lock_guard lock(state_->mutex);
      state_->readerExited = true;
      toJoin = std::move(state_->cancelThread);
    }
    state_->cv.notify_all();
    if (toJoin.joinable()) {
      toJoin.join();
    }
  }

private:
  // Thread affinity: thread-safe. `mutex` guards `cancelRequested`,
  // `readerExited`, and `cancelThread`. `readerThread` is immutable after
  // WinStdinCanceller construction and closed in ~State() after joining.
  struct State {
    std::mutex mutex;
    std::condition_variable cv;
    UniqueWinHandle readerThread;
    bool cancelRequested = false;
    bool readerExited = false;
    std::thread cancelThread;
  };

  static void cancelOnce(HANDLE readerThread) {
    HANDLE in = GetStdHandle(STD_INPUT_HANDLE);
    if (in != nullptr && in != INVALID_HANDLE_VALUE) {
      (void)CancelIoEx(in, nullptr);
    }
    if (readerThread != nullptr && readerThread != INVALID_HANDLE_VALUE) {
      (void)CancelSynchronousIo(readerThread);
    }
  }

  static void runCancelLoop(const std::shared_ptr<State>& state) {
    std::unique_lock lock(state->mutex);
    while (!state->readerExited) {
      HANDLE threadHandle = state->readerThread.get();
      lock.unlock();
      cancelOnce(threadHandle);
      lock.lock();
      state->cv.wait_for(lock, kWinCancelRetryInterval, [&state] { return state->readerExited; });
    }
  }

  static void requestCancel(const std::shared_ptr<State>& state) {
    HANDLE fallbackHandle = nullptr;
    {
      const std::lock_guard lock(state->mutex);
      state->cancelRequested = true;
      if (state->readerExited) {
        return;
      }
      if (!state->cancelThread.joinable()) {
        try {
          state->cancelThread = std::thread([state] { runCancelLoop(state); });
          return;
        } catch (const std::system_error&) {
          fallbackHandle = state->readerThread.get();
        }
      } else {
        state->cv.notify_all();
        return;
      }
    }
    // Best-effort direct cancel if the OS refused to spawn a helper thread.
    cancelOnce(fallbackHandle);
  }

  // Shared between WinStdinCanceller, weak onBroken callbacks, and the
  // optional cancel retry thread so no raw `this` crosses threads (Rule 12).
  std::shared_ptr<State> state_;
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
// Thread affinity: thread-safe. emit(), emitter(), and broken() may be called
// from any thread. stopAndDrain() and the destructor run on the owning thread
// (main()).
//
// Ownership: owns `writerThread_` (joined in stopAndDrain() / destructor) and
// shares `state_` with `writerThread_` and weak `emitter()` callbacks so no
// raw `this` pointer crosses threads (Rule 12).
class StdoutWriter {
public:
  explicit StdoutWriter(std::function<void()> onBroken)
      : StdoutWriter(
#ifndef _WIN32
            STDOUT_FILENO, WakePipe::create(),
#endif
            kMaxQueuedStdoutMessages, kMaxQueuedStdoutBytes, std::move(onBroken)) {
  }

#ifndef _WIN32
  StdoutWriter(int outFd, WakePipe stopPipe, size_t maxMessages, size_t maxBytes, std::function<void()> onBroken)
      : state_(std::make_shared<State>(outFd, std::move(stopPipe), maxMessages, maxBytes, std::move(onBroken))) {
    struct stat st{};
    if (::fstat(state_->outFd, &st) == 0 && (S_ISFIFO(st.st_mode) || S_ISSOCK(st.st_mode))) {
      const int flags = ::fcntl(state_->outFd, F_GETFL);
      if (flags >= 0 && ::fcntl(state_->outFd, F_SETFL, addFlag(flags, O_NONBLOCK)) == 0) {
        state_->nonBlocking = true;
      }
    }
    writerThread_ = std::thread([state = state_] { run(state); });
  }
#else
  StdoutWriter(size_t maxMessages, size_t maxBytes, std::function<void()> onBroken)
      : state_(std::make_shared<State>(maxMessages, maxBytes, std::move(onBroken))) {
    writerThread_ = std::thread([state = state_] { run(state); });
  }
#endif

  StdoutWriter(const StdoutWriter&) = delete;
  StdoutWriter& operator=(const StdoutWriter&) = delete;

  ~StdoutWriter() { stopAndDrain(kStdoutDrainTimeout); }

  // Enqueues one JSON line for output. Returns false on broken pipe, shutdown,
  // or queue overflow. Queue overflow triggers broken-pipe teardown so no
  // protocol reply is ever silently discarded.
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

  void stopAndDrain(std::chrono::milliseconds timeout) {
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
    {
      std::unique_lock lock(state_->mutex);
      if (!state_->exitCv.wait_until(lock, deadline, [this] { return state_->writerExited; })) {
        state_->abortWrite = true;
        state_->cv.notify_all();
        HANDLE out = GetStdHandle(STD_OUTPUT_HANDLE);
        while (!state_->writerExited) {
          HANDLE threadHandle = state_->writerThreadHandle.get();
          lock.unlock();
          if (out != nullptr && out != INVALID_HANDLE_VALUE) {
            (void)CancelIoEx(out, nullptr);
          }
          if (threadHandle != nullptr && threadHandle != INVALID_HANDLE_VALUE) {
            (void)CancelSynchronousIo(threadHandle);
          }
          lock.lock();
          state_->exitCv.wait_for(lock, kWinCancelRetryInterval, [this] { return state_->writerExited; });
        }
      }
    }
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
#endif
    if (writerThread_.joinable()) {
      writerThread_.join();
    }
  }

private:
  // Shared state between StdoutWriter on main(), writerThread_, and weak
  // emitter() callbacks.
  //
  // Thread affinity: thread-safe. `mutex` guards `queue`, `queuedBytes`,
  // `stopping`, `drainDeadline` (and on Windows: `abortWrite`, `writerExited`,
  // `writerThreadHandle`). `broken` is an atomic. `onBroken`, `maxMessages`,
  // `maxBytes`, `outFd`, `nonBlocking`, and `stopPipe` are immutable once
  // `writerThread_` starts.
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
    std::atomic<bool> broken{false};
#ifndef _WIN32
    int outFd = STDOUT_FILENO;
    bool nonBlocking = false;
    WakePipe stopPipe;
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
    bool abortWrite = false;
    bool writerExited = false;
#endif
  };

  static bool emitState(State& state, const nlohmann::json& message) {
    if (state.broken.load(std::memory_order_acquire)) {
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

  static void markBroken(State& state) {
    const bool first = !state.broken.exchange(true, std::memory_order_acq_rel);
    {
      const std::lock_guard lock(state.mutex);
      state.queue.clear();
      state.queuedBytes = 0;
#ifdef _WIN32
      state.abortWrite = true;
#endif
    }
    state.cv.notify_all();
#ifndef _WIN32
    state.stopPipe.signal();
#endif
    if (first && state.onBroken) {
      state.onBroken();
    }
  }

  static bool writeBatch(State& state, std::string_view data) {
#ifdef _WIN32
    HANDLE out = GetStdHandle(STD_OUTPUT_HANDLE);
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
      if (state.broken.load(std::memory_order_acquire)) {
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

  static void run(const std::shared_ptr<State>& state) {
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
          s.writerExited = true;
        }
        s.exitCv.notify_all();
      }
    } exitGuard{*state};
    {
      HANDLE dup = nullptr;
      if (DuplicateHandle(GetCurrentProcess(), GetCurrentThread(), GetCurrentProcess(), &dup,
                          THREAD_TERMINATE | SYNCHRONIZE, FALSE, 0)) {
        const std::lock_guard lock(state->mutex);
        state->writerThreadHandle.reset(dup);
      }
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
