// nodetool-account-helper: the cloud account of the Electron desktop app.
//
//   nodetool-account-helper --server https://api.nodetool.ai [--data-dir DIR]
//
// Reads JSON lines on stdin and writes JSON lines on stdout (README,
// "Protocol"). Exits when stdin closes or stdout breaks.
#include "account_helper.h"
#include "data_dir.h"
#include "pipe_transport.h"

#include "nodetool/account/http_token_endpoint.h"
#include "nodetool/account/keychain_store.h"
#include "nodetool/account/origin.h"
#include "nodetool/account/policy.h"

#ifdef NODETOOL_ACCOUNT_HELPER_TESTING
#include "file_secret_store.h"
#endif

#include <nlohmann/json.hpp>

#include <algorithm>
#include <array>
#include <atomic>
#include <cerrno>
#include <chrono>
#include <condition_variable>
#include <csignal>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <deque>
#include <functional>
#include <memory>
#include <mutex>
#include <optional>
#include <string>
#include <thread>

#ifdef _WIN32
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <fcntl.h>
#include <io.h>
#include <winsock2.h>
#include <windows.h>
#else
#include <fcntl.h>
#include <poll.h>
#include <sys/stat.h>
#include <unistd.h>
#endif

namespace {

using nodetool::account_helper::AccountHelper;
using nodetool::account_helper::HelperOptions;
using nodetool::account_helper::PipeTransport;

// A line longer than this is not a message of the protocol and is dropped
// without buffering the rest of the line in memory.
constexpr size_t kMaxLineBytes = size_t{1} << 20U;
// Shrink the reusable stdin line buffer whenever a valid line grows past this.
constexpr size_t kLineShrinkThreshold = size_t{64} * 1024;
constexpr size_t kStdinChunkBytes = size_t{64} * 1024;

// Bounded stdout writer queue limits so a stalled parent never causes
// unbounded memory growth or blocks the stdin reader thread.
constexpr size_t kMaxQueuedStdoutMessages = 4096;
constexpr size_t kMaxQueuedStdoutBytes = size_t{4} * 1024 * 1024;
constexpr size_t kStdoutCoalesceBytes = size_t{64} * 1024;
constexpr std::chrono::milliseconds kStdoutDrainTimeout{200};

#ifndef _WIN32
constexpr int addFlag(int current, int flag) {
  return static_cast<int>(static_cast<unsigned int>(current) | static_cast<unsigned int>(flag));
}

constexpr bool hasPollEvent(short revents, unsigned int mask) {
  return (static_cast<unsigned int>(revents) & mask) != 0U;
}
#endif

#ifndef _WIN32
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

// Self-pipe used to interrupt a thread blocked in poll().
//
// Thread affinity: thread-safe. signal() may be called from any thread while
// the owning thread polls readFd() and calls drain().
class WakePipe {
public:
  WakePipe() {
    std::array<int, 2> fds{-1, -1};
    if (::pipe(fds.data()) == 0) {
      read_ = UniqueFd(fds[0]);
      write_ = UniqueFd(fds[1]);
      for (const int fd : fds) {
        const int fdFlags = ::fcntl(fd, F_GETFD);
        if (fdFlags >= 0) {
          (void)::fcntl(fd, F_SETFD, addFlag(fdFlags, FD_CLOEXEC));
        }
        const int statusFlags = ::fcntl(fd, F_GETFL);
        if (statusFlags >= 0) {
          (void)::fcntl(fd, F_SETFL, addFlag(statusFlags, O_NONBLOCK));
        }
      }
    }
  }

  int readFd() const { return read_.get(); }

  void signal() const {
    if (!write_.valid()) {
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
    if (!read_.valid()) {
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
  UniqueFd read_;
  UniqueFd write_;
};
#endif

// Dedicated bounded stdout writer thread so blocking pipe writes never stall
// the stdin reader or worker threads, and broken stdout triggers orderly
// shutdown instead of SIGPIPE termination.
//
// Thread affinity: thread-safe. emit() and broken() may be called from any
// thread. stopAndDrain() and the destructor run on main(). `mutex_` guards
// `queue_`, `queuedBytes_`, `stopping_`, and `drainDeadline_`.
//
// Ownership: owns `writerThread_` (joined in stopAndDrain() / destructor) and
// on POSIX owns its `stopPipe_` wake pipe.
class StdoutWriter {
public:
  explicit StdoutWriter(std::function<void()> onBroken) : onBroken_(std::move(onBroken)) {
#ifndef _WIN32
    struct stat st{};
    if (::fstat(STDOUT_FILENO, &st) == 0 && (S_ISFIFO(st.st_mode) || S_ISSOCK(st.st_mode))) {
      const int flags = ::fcntl(STDOUT_FILENO, F_GETFL);
      if (flags >= 0 && ::fcntl(STDOUT_FILENO, F_SETFL, addFlag(flags, O_NONBLOCK)) == 0) {
        nonBlocking_ = true;
      }
    }
#endif
    writerThread_ = std::thread([this] { run(); });
  }

  StdoutWriter(const StdoutWriter&) = delete;
  StdoutWriter& operator=(const StdoutWriter&) = delete;

  ~StdoutWriter() { stopAndDrain(kStdoutDrainTimeout); }

  void emit(const nlohmann::json& message) {
    if (broken_.load(std::memory_order_acquire)) {
      return;
    }
    std::string line = message.dump(-1, ' ', false, nlohmann::json::error_handler_t::replace);
    line.push_back('\n');
    {
      const std::lock_guard lock(mutex_);
      if (stopping_ || broken_.load(std::memory_order_relaxed)) {
        return;
      }
      if (queue_.size() >= kMaxQueuedStdoutMessages || queuedBytes_ + line.size() > kMaxQueuedStdoutBytes) {
        // Drop excess messages rather than blocking the stdin reader on a
        // stalled parent pipe.
        return;
      }
      queuedBytes_ += line.size();
      queue_.push_back(std::move(line));
    }
    cv_.notify_one();
  }

  bool broken() const { return broken_.load(std::memory_order_acquire); }

  void stopAndDrain(std::chrono::milliseconds timeout) {
    {
      const std::lock_guard lock(mutex_);
      if (!stopping_) {
        stopping_ = true;
        drainDeadline_ = std::chrono::steady_clock::now() + timeout;
      }
    }
    cv_.notify_one();
#ifndef _WIN32
    stopPipe_.signal();
#endif
    if (writerThread_.joinable()) {
      writerThread_.join();
    }
  }

private:
  void markBroken() {
    const bool first = !broken_.exchange(true, std::memory_order_acq_rel);
    {
      const std::lock_guard lock(mutex_);
      queue_.clear();
      queuedBytes_ = 0;
    }
    if (first && onBroken_) {
      onBroken_();
    }
  }

  bool writeBatch(std::string_view data) {
#ifdef _WIN32
    HANDLE out = GetStdHandle(STD_OUTPUT_HANDLE);
    size_t offset = 0;
    while (offset < data.size()) {
      DWORD written = 0;
      const DWORD chunk = static_cast<DWORD>(std::min<size_t>(data.size() - offset, 64 * 1024));
      if (!WriteFile(out, data.data() + offset, chunk, &written, nullptr) || written == 0) {
        markBroken();
        return false;
      }
      offset += written;
    }
    return true;
#else
    size_t offset = 0;
    while (offset < data.size()) {
      const ssize_t n = ::write(STDOUT_FILENO, data.data() + offset, data.size() - offset);
      if (n > 0) {
        offset += static_cast<size_t>(n);
        continue;
      }
      if (n < 0 && errno == EINTR) {
        continue;
      }
      if (n < 0 && (errno == EAGAIN || errno == EWOULDBLOCK) && nonBlocking_) {
        for (;;) {
          int pollTimeoutMs = -1;
          {
            const std::lock_guard lock(mutex_);
            if (stopping_) {
              const auto rem = std::chrono::duration_cast<std::chrono::milliseconds>(
                                   drainDeadline_ - std::chrono::steady_clock::now())
                                   .count();
              if (rem <= 0) {
                return false;
              }
              pollTimeoutMs = static_cast<int>(rem);
            }
          }
          std::array<pollfd, 2> fds{};
          fds[0].fd = STDOUT_FILENO;
          fds[0].events = POLLOUT;
          fds[1].fd = stopPipe_.readFd();
          fds[1].events = POLLIN;
          const nfds_t nfds = stopPipe_.readFd() >= 0 ? 2 : 1;
          const int ready = ::poll(fds.data(), nfds, pollTimeoutMs);
          if (ready < 0) {
            if (errno == EINTR) {
              continue;
            }
            markBroken();
            return false;
          }
          if (ready == 0) {
            // Drain deadline expired while parent stdout remained stalled.
            return false;
          }
          if (nfds == 2 && fds[1].revents != 0) {
            stopPipe_.drain();
            // Re-enter poll with the now-active drainDeadline_.
            continue;
          }
          constexpr unsigned int kErrorEvents =
              static_cast<unsigned int>(POLLERR) | static_cast<unsigned int>(POLLHUP) |
              static_cast<unsigned int>(POLLNVAL);
          if (hasPollEvent(fds[0].revents, kErrorEvents)) {
            markBroken();
            return false;
          }
          if (hasPollEvent(fds[0].revents, static_cast<unsigned int>(POLLOUT))) {
            break;
          }
        }
        continue;
      }
      markBroken();
      return false;
    }
    return true;
#endif
  }

  void run() {
    std::string batch;
    for (;;) {
      batch.clear();
      {
        std::unique_lock lock(mutex_);
        cv_.wait(lock, [this] { return !queue_.empty() || stopping_ || broken_.load(std::memory_order_relaxed); });
        if (broken_.load(std::memory_order_relaxed)) {
          return;
        }
        if (queue_.empty()) {
          if (stopping_) {
            return;
          }
          continue;
        }
        if (queue_.size() == 1) {
          batch = std::move(queue_.front());
          queuedBytes_ -= batch.size();
          queue_.pop_front();
        } else {
          while (!queue_.empty() && (batch.empty() || batch.size() + queue_.front().size() <= kStdoutCoalesceBytes)) {
            batch.append(queue_.front());
            queuedBytes_ -= queue_.front().size();
            queue_.pop_front();
          }
        }
      }
      if (!writeBatch(batch)) {
        return;
      }
      if (batch.capacity() > kStdoutCoalesceBytes * 2) {
        std::string().swap(batch);
      }
    }
  }

  const std::function<void()> onBroken_;
  std::atomic<bool> broken_{false};
#ifndef _WIN32
  bool nonBlocking_ = false;
  WakePipe stopPipe_;
#endif
  std::mutex mutex_;
  std::condition_variable cv_;
  std::deque<std::string> queue_;
  size_t queuedBytes_ = 0;
  bool stopping_ = false;
  std::chrono::steady_clock::time_point drainDeadline_{};
  std::thread writerThread_;
};

// Reads newline-delimited frames from stdin using a fixed chunk buffer. Any
// line exceeding `kMaxLineBytes` is discarded without allocating its full
// length, and oversized reusable capacity is released immediately.
//
// Thread affinity: main thread only.
void readStdinLines(const std::function<void(const std::string&)>& onLine,
#ifndef _WIN32
                    const WakePipe& wakePipe,
#endif
                    const StdoutWriter& writer) {
  std::array<char, kStdinChunkBytes> chunk{};
  std::string line;
  bool discarding = false;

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

  while (!writer.broken()) {
#ifdef _WIN32
    DWORD got = 0;
    if (!ReadFile(GetStdHandle(STD_INPUT_HANDLE), chunk.data(), static_cast<DWORD>(chunk.size()), &got, nullptr) ||
        got == 0) {
      break;
    }
    consume(chunk.data(), static_cast<size_t>(got));
#else
    std::array<pollfd, 2> fds{};
    fds[0].fd = STDIN_FILENO;
    fds[0].events = POLLIN;
    fds[1].fd = wakePipe.readFd();
    fds[1].events = POLLIN;
    const nfds_t nfds = wakePipe.readFd() >= 0 ? 2 : 1;
    const int ready = ::poll(fds.data(), nfds, -1);
    if (ready < 0) {
      if (errno == EINTR) {
        continue;
      }
      break;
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
    const ssize_t got = ::read(STDIN_FILENO, chunk.data(), chunk.size());
    if (got < 0) {
      if (errno == EINTR) {
        continue;
      }
      break;
    }
    if (got == 0) {
      break;
    }
    consume(chunk.data(), static_cast<size_t>(got));
#endif
  }

  if (!writer.broken() && !discarding && !line.empty()) {
    dispatchLine();
  }
}

std::string hostName() {
  char name[256] = {};
#ifdef _WIN32
  WSADATA data;
  WSAStartup(MAKEWORD(2, 2), &data);
#endif
  if (gethostname(name, sizeof(name) - 1) != 0) {
    return "Desktop";
  }
  return name;
}

std::optional<std::string> argValue(int argc, char** argv, std::string_view flag) {
  for (int i = 1; i + 1 < argc; ++i) {
    if (flag == argv[i]) {
      return std::string(argv[i + 1]);
    }
  }
  return std::nullopt;
}

#ifdef NODETOOL_ACCOUNT_HELPER_TESTING
// NODETOOL_ACCOUNT_HELPER_TEST_FAULT names a FaultPoint at which the test
// helper exits at once, as a process kill would.
std::function<void(nodetool::account::FaultPoint)> testFault() {
  const char* value = std::getenv("NODETOOL_ACCOUNT_HELPER_TEST_FAULT");
  if (value == nullptr) {
    return {};
  }
  const std::string name(value);
  return [name](nodetool::account::FaultPoint point) {
    using nodetool::account::FaultPoint;
    const bool hit = (name == "AfterGenerationWrite" && point == FaultPoint::AfterGenerationWrite) ||
                     (name == "AfterRecordWrite" && point == FaultPoint::AfterRecordWrite);
    if (hit) {
      std::fflush(stdout);
      std::_Exit(70);
    }
  };
}
#endif

} // namespace

int main(int argc, char** argv) {
#ifdef _WIN32
  _setmode(_fileno(stdin), _O_BINARY);
  _setmode(_fileno(stdout), _O_BINARY);
#else
  std::signal(SIGPIPE, SIG_IGN);
#endif

#ifndef _WIN32
  WakePipe stdinWake;
  StdoutWriter writer([&stdinWake] { stdinWake.signal(); });
#else
  StdoutWriter writer([] { (void)CancelIoEx(GetStdHandle(STD_INPUT_HANDLE), nullptr); });
#endif

  const auto emit = [&writer](const nlohmann::json& message) { writer.emit(message); };

  const std::string server = argValue(argc, argv, "--server").value_or("");
  std::optional<std::filesystem::path> dataDir;
  if (auto dir = argValue(argc, argv, "--data-dir")) {
    dataDir = std::filesystem::path(*dir);
  } else {
    dataDir = nodetool::account_helper::sharedDataDir();
  }
  if (!dataDir) {
    emit({{"type", "fatal"}, {"message", "The data folder of this user is unknown."}});
    writer.stopAndDrain(kStdoutDrainTimeout);
    return 2;
  }

  PipeTransport transport(emit);
  const std::string origin = nodetool::account::canonicalHttpsOrigin(server).value_or(std::string());
  nodetool::account::HttpTokenEndpoint endpoint(transport, origin);

  std::unique_ptr<nodetool::account::SecretStore> store;
  bool keychainAvailable = true;
#ifdef NODETOOL_ACCOUNT_HELPER_TESTING
  if (const char* dir = std::getenv("NODETOOL_ACCOUNT_HELPER_TEST_STORE")) {
    store = std::make_unique<nodetool::account_helper::FileSecretStore>(dir);
  }
#endif
  if (!store) {
    auto keychain = std::make_unique<nodetool::account::KeychainStore>();
    if (keychain->available()) {
      store = std::move(keychain);
    } else {
      // The sign-in then lasts until the app closes (SR2).
      store = std::make_unique<nodetool::account::MemorySecretStore>();
      keychainAvailable = false;
    }
  }

  HelperOptions options;
  options.dataDir = *dataDir;
  options.serverOrigin = origin;
  options.deviceName = hostName();
  options.store = store.get();
  options.keychainAvailable = keychainAvailable;
  options.endpoint = &endpoint;
  options.transport = &transport;
  options.policy = nodetool::account::readManagedPolicy;
#ifdef NODETOOL_ACCOUNT_HELPER_TESTING
  options.fault = testFault();
  if (const char* tick = std::getenv("NODETOOL_ACCOUNT_HELPER_TEST_TICK_MS")) {
    options.tick = std::chrono::milliseconds(std::atoi(tick));
  }
  if (const char* policy = std::getenv("NODETOOL_ACCOUNT_HELPER_TEST_POLICY")) {
    const std::filesystem::path policyPath(policy);
    options.policy = [policyPath] { return nodetool::account::readPolicyFile(policyPath); };
  }
#endif

  {
    AccountHelper helper(std::move(options), emit);
    emit({{"type", "ready"}, {"protocol", 2}});
    readStdinLines(
        [&](const std::string& line) {
          const nlohmann::json message = nlohmann::json::parse(line, nullptr, false);
          if (!message.is_object()) {
            return;
          }
          const auto type = message.find("type");
          if (type != message.end() && type->is_string() && *type == "httpResponse") {
            const auto id = message.find("id");
            const auto status = message.find("status");
            const auto body = message.find("body");
            if (id == message.end() || !id->is_number_unsigned()) {
              return;
            }
            nodetool::account::HttpResponse response;
            response.status = status != message.end() && status->is_number_integer() ? status->get<int>() : 0;
            response.body = body != message.end() && body->is_string() ? body->get<std::string>() : std::string();
            transport.deliver(id->get<uint64_t>(), std::move(response));
            return;
          }
          helper.handle(message);
        },
#ifndef _WIN32
        stdinWake,
#endif
        writer);
    // stdin closed or stdout broke: the app is quitting. Waiting requests end
    // first, so the helper's threads can be joined.
    transport.close();
  }
  writer.stopAndDrain(kStdoutDrainTimeout);
  return 0;
}
