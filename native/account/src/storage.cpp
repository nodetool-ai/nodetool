#include "nodetool/account/storage.h"

#include "nodetool/account/crypto.h"
#include "nodetool/account/project_lock.h"

#include <algorithm>
#include <array>
#include <cctype>
#include <cerrno>
#include <condition_variable>
#include <cstdio>
#include <fstream>
#include <functional>
#include <mutex>
#include <optional>
#include <system_error>
#include <thread>

#ifdef _WIN32
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <io.h>
#include <windows.h>
#else
#include <fcntl.h>
#include <sys/file.h>
#include <sys/stat.h>
#include <unistd.h>
#endif

namespace nodetool::account {
namespace {

std::string itemKey(std::string_view service, std::string_view account) {
  std::string key(service);
  key.push_back('\n');
  key.append(account);
  return key;
}

std::string shortHash(std::string_view value) {
  const auto digest = sha256(value);
  return hexEncode(digest.data(), digest.size()).substr(0, 16);
}

constexpr std::array<char, 3> kMagic = {'N', 'T', 'G'};
constexpr std::chrono::microseconds kLockBackoffMin{100};
constexpr std::chrono::microseconds kLockBackoffMax{5000};

uint64_t nextRandom(uint64_t& state) {
  state += 0x9e3779b97f4a7c15ull;
  uint64_t z = state;
  z = (z ^ (z >> 30U)) * 0xbf58476d1ce4e5b9ull;
  z = (z ^ (z >> 27U)) * 0x94d049bb133111ebull;
  return z ^ (z >> 31U);
}

std::chrono::microseconds jitteredBackoff(std::chrono::microseconds base, uint64_t& rng) {
  const int64_t half = std::max<int64_t>(1, base.count() / 2);
  const int64_t span = std::max<int64_t>(1, base.count() - half + 1);
  return std::chrono::microseconds(half + static_cast<int64_t>(nextRandom(rng) % static_cast<uint64_t>(span)));
}

// Stack-only waiter that turns a std::stop_token into an immediate CV wakeup
// when AccountLock::acquire() backs off under contention.
//
// Thread affinity: one thread owns the object and calls waitFor(). The stop
// callback may run on any thread that triggers the stop source.
class StopWaiter {
public:
  explicit StopWaiter(std::stop_token stop)
      : state_(std::make_shared<State>()),
        callback_(std::move(stop), [weak = std::weak_ptr<State>(state_)] {
          if (const auto state = weak.lock()) {
            {
              const std::lock_guard lock(state->mutex);
              state->stopped = true;
            }
            state->cv.notify_one();
          }
        }) {}
  StopWaiter(const StopWaiter&) = delete;
  StopWaiter& operator=(const StopWaiter&) = delete;
  StopWaiter(StopWaiter&&) = delete;
  StopWaiter& operator=(StopWaiter&&) = delete;
  ~StopWaiter() = default;

  bool waitFor(std::chrono::microseconds duration) {
    std::unique_lock lock(state_->mutex);
    return state_->cv.wait_for(lock, duration, [&] { return state_->stopped; });
  }

private:
  // Thread affinity: thread-safe. `mutex` guards `stopped`.
  struct State {
    std::mutex mutex;
    std::condition_variable cv;
    bool stopped = false;
  };
  // Shared between StopWaiter and the stop_callback weak capture so the
  // cross-thread callback never captures raw `this` (Rule 12). Declared
  // before `callback_` so `~StopWaiter()` disconnects the callback first.
  std::shared_ptr<State> state_;
  std::stop_callback<std::function<void()>> callback_;
};

int64_t currentPid() {
#ifdef _WIN32
  return static_cast<int64_t>(GetCurrentProcessId());
#else
  return static_cast<int64_t>(::getpid());
#endif
}

bool isHexToken(std::string_view value) {
  if (value.size() != 12) {
    return false;
  }
  return std::all_of(value.begin(), value.end(), [](unsigned char c) { return std::isxdigit(c) != 0; });
}

std::optional<int64_t> parsePositiveInt(std::string_view value) {
  if (value.empty() || value.size() > 18) {
    return std::nullopt;
  }
  int64_t out = 0;
  for (const char c : value) {
    if (c < '0' || c > '9') {
      return std::nullopt;
    }
    out = out * 10 + (c - '0');
  }
  return out > 0 ? std::optional<int64_t>(out) : std::nullopt;
}

// Sweeps orphaned `<target>.tmp-<pid>-<12hex>` files belonging exclusively to
// `targetPath` whose creator process is confirmed dead. Never removes files
// for other basenames, legacy files without PID ownership, files belonging to
// `selfPid`, or files whose creator process is alive or inaccessible (EPERM).
void sweepStaleTempFiles(const std::filesystem::path& targetPath, int64_t selfPid) {
  const std::filesystem::path dir = targetPath.parent_path();
  const std::string targetName = targetPath.filename().string();
  if (dir.empty() || targetName.empty()) {
    return;
  }
  const std::string prefix = targetName + ".tmp-";
  std::error_code ec;
  for (const auto& entry : std::filesystem::directory_iterator(dir, ec)) {
    if (ec) {
      break;
    }
    std::error_code statusEc;
    const auto status = entry.symlink_status(statusEc);
    if (statusEc || !std::filesystem::is_regular_file(status)) {
      continue;
    }
    const std::string name = entry.path().filename().string();
    if (!name.starts_with(prefix)) {
      continue;
    }
    const std::string_view suffix = std::string_view(name).substr(prefix.size());
    const size_t dash = suffix.find('-');
    if (dash == std::string_view::npos) {
      continue;
    }
    const auto pid = parsePositiveInt(suffix.substr(0, dash));
    const std::string_view nonce = suffix.substr(dash + 1);
    if (!pid || !isHexToken(nonce)) {
      continue;
    }
    if (*pid == selfPid || probeProcessIdentity(*pid).status != ProcessIdentityStatus::ConfirmedDead) {
      continue;
    }
    std::error_code removeEc;
    std::filesystem::remove(entry.path(), removeEc);
  }
}

} // namespace

std::optional<std::string> MemorySecretStore::read(std::string_view service, std::string_view account) {
  const std::lock_guard lock(mutex_);
  const auto it = items_.find(itemKey(service, account));
  if (it == items_.end()) {
    return std::nullopt;
  }
  return it->second;
}

bool MemorySecretStore::write(std::string_view service, std::string_view account, std::string_view value) {
  const std::lock_guard lock(mutex_);
  items_[itemKey(service, account)] = std::string(value);
  return true;
}

void MemorySecretStore::remove(std::string_view service, std::string_view account) {
  const std::lock_guard lock(mutex_);
  items_.erase(itemKey(service, account));
}

std::map<std::string, std::string> MemorySecretStore::snapshot() const {
  const std::lock_guard lock(mutex_);
  return items_;
}

std::string keychainAccount(std::string_view serverOrigin, std::string_view userId) {
  std::string account(serverOrigin);
  account.push_back('#');
  account.append(userId);
  return account;
}

std::filesystem::path accountDir(const std::filesystem::path& dataDir, std::string_view serverOrigin,
                                 std::string_view userId) {
  return dataDir / "accounts" / (serverKey(serverOrigin) + "-" + shortHash(userId));
}

// ── AccountLock ──────────────────────────────────────────────────────────

std::optional<AccountLock> AccountLock::acquire(const std::filesystem::path& path,
                                                std::chrono::milliseconds timeout, std::stop_token stop) {
  if (stop.stop_requested()) {
    return std::nullopt;
  }
  std::error_code ec;
  std::filesystem::create_directories(path.parent_path(), ec);
  const auto deadline = std::chrono::steady_clock::now() + timeout;
  uint64_t rng = static_cast<uint64_t>(std::chrono::steady_clock::now().time_since_epoch().count()) ^
                 reinterpret_cast<uintptr_t>(&deadline);
  std::chrono::microseconds backoff = kLockBackoffMin;
  std::optional<StopWaiter> waiter;

  const auto waitBackoff = [&]() -> bool {
    const auto now = std::chrono::steady_clock::now();
    if (stop.stop_requested() || now >= deadline) {
      return false;
    }
    const auto remaining = std::chrono::duration_cast<std::chrono::microseconds>(deadline - now);
    if (remaining.count() <= 0) {
      return false;
    }
    const auto delay = std::min(jitteredBackoff(backoff, rng), remaining);
    backoff = std::min(backoff * 2, kLockBackoffMax);
    if (stop.stop_possible()) {
      if (!waiter) {
        waiter.emplace(stop);
      }
      if (waiter->waitFor(delay)) {
        return false;
      }
    } else {
      std::this_thread::sleep_for(delay);
    }
    return !stop.stop_requested();
  };

#ifdef _WIN32
  HANDLE file = CreateFileW(path.wstring().c_str(), GENERIC_READ | GENERIC_WRITE,
                            FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, nullptr, OPEN_ALWAYS,
                            FILE_ATTRIBUTE_NORMAL, nullptr);
  if (file == INVALID_HANDLE_VALUE) {
    return std::nullopt;
  }
  for (;;) {
    OVERLAPPED overlapped{};
    if (LockFileEx(file, LOCKFILE_EXCLUSIVE_LOCK | LOCKFILE_FAIL_IMMEDIATELY, 0, 1, 0, &overlapped)) {
      return AccountLock(reinterpret_cast<intptr_t>(file));
    }
    const DWORD err = GetLastError();
    if (err != ERROR_LOCK_VIOLATION && err != ERROR_IO_PENDING) {
      CloseHandle(file);
      return std::nullopt;
    }
    if (!waitBackoff()) {
      CloseHandle(file);
      return std::nullopt;
    }
  }
#else
  int fd = -1;
  for (;;) {
    fd = ::open(path.c_str(), O_RDWR | O_CREAT | O_CLOEXEC, 0600);
    if (fd >= 0) {
      break;
    }
    if (errno != EINTR || stop.stop_requested()) {
      return std::nullopt;
    }
  }
  for (;;) {
    if (::flock(fd, LOCK_EX | LOCK_NB) == 0) {
      return AccountLock(fd);
    }
    const int err = errno;
    if (err == EINTR) {
      if (stop.stop_requested() || std::chrono::steady_clock::now() >= deadline) {
        ::close(fd);
        return std::nullopt;
      }
      continue;
    }
    if (err != EWOULDBLOCK && err != EAGAIN) {
      ::close(fd);
      return std::nullopt;
    }
    if (!waitBackoff()) {
      ::close(fd);
      return std::nullopt;
    }
  }
#endif
}

AccountLock::AccountLock(AccountLock&& other) noexcept : handle_(other.handle_) { other.handle_ = -1; }

AccountLock& AccountLock::operator=(AccountLock&& other) noexcept {
  if (this != &other) {
    release();
    handle_ = other.handle_;
    other.handle_ = -1;
  }
  return *this;
}

AccountLock::~AccountLock() { release(); }

void AccountLock::release() {
  if (handle_ == -1) {
    return;
  }
#ifdef _WIN32
  HANDLE file = reinterpret_cast<HANDLE>(handle_);
  OVERLAPPED overlapped{};
  UnlockFileEx(file, 0, 1, 0, &overlapped);
  CloseHandle(file);
#else
  const int fd = static_cast<int>(handle_);
  while (::flock(fd, LOCK_UN) != 0 && errno == EINTR) {
  }
  ::close(fd);
#endif
  handle_ = -1;
}

// ── Files ────────────────────────────────────────────────────────────────

bool writeFileAtomically(const std::filesystem::path& path, std::string_view bytes) {
  std::error_code ec;
  std::filesystem::create_directories(path.parent_path(), ec);
  const int64_t selfPid = currentPid();
  const auto nonce = randomBytes(6);
  std::filesystem::path temp = path;
  temp += ".tmp-" + std::to_string(selfPid) + "-" + hexEncode(nonce.data(), nonce.size());
#ifdef _WIN32
  HANDLE file = CreateFileW(temp.wstring().c_str(), GENERIC_WRITE, 0, nullptr, CREATE_NEW,
                            FILE_ATTRIBUTE_NORMAL, nullptr);
  if (file == INVALID_HANDLE_VALUE) {
    return false;
  }
  DWORD written = 0;
  const bool ok = WriteFile(file, bytes.data(), static_cast<DWORD>(bytes.size()), &written, nullptr) &&
                  written == bytes.size() && FlushFileBuffers(file);
  CloseHandle(file);
  if (!ok || !MoveFileExW(temp.wstring().c_str(), path.wstring().c_str(),
                          MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH)) {
    DeleteFileW(temp.wstring().c_str());
    return false;
  }
  sweepStaleTempFiles(path, selfPid);
  return true;
#else
  int fd = -1;
  for (;;) {
    fd = ::open(temp.c_str(), O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC, 0600);
    if (fd >= 0) {
      break;
    }
    if (errno != EINTR) {
      return false;
    }
  }
  size_t done = 0;
  bool ok = true;
  while (done < bytes.size()) {
    const ssize_t n = ::write(fd, bytes.data() + done, bytes.size() - done);
    if (n < 0) {
      if (errno == EINTR) {
        continue;
      }
      ok = false;
      break;
    }
    if (n == 0) {
      ok = false;
      break;
    }
    done += static_cast<size_t>(n);
  }
  while (ok) {
    if (::fsync(fd) == 0) {
      break;
    }
    if (errno == EINTR) {
      continue;
    }
    ok = false;
  }
  ::close(fd);
  if (!ok || ::rename(temp.c_str(), path.c_str()) != 0) {
    ::unlink(temp.c_str());
    return false;
  }
  sweepStaleTempFiles(path, selfPid);
  return true;
#endif
}

FileReadResult readWholeFileResult(const std::filesystem::path& path, size_t maxBytes) {
#ifdef _WIN32
  HANDLE file = CreateFileW(path.wstring().c_str(), GENERIC_READ,
                            FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, nullptr, OPEN_EXISTING,
                            FILE_ATTRIBUTE_NORMAL, nullptr);
  if (file == INVALID_HANDLE_VALUE) {
    const DWORD err = GetLastError();
    if (err == ERROR_FILE_NOT_FOUND || err == ERROR_PATH_NOT_FOUND) {
      return {FileReadStatus::NotFound, {}};
    }
    return {FileReadStatus::Error, {}};
  }
  // Thread affinity: stack-scoped RAII closer on the calling thread.
  struct FileCloser {
    HANDLE handle;
    explicit FileCloser(HANDLE h) : handle(h) {}
    ~FileCloser() { CloseHandle(handle); }
    FileCloser(const FileCloser&) = delete;
    FileCloser& operator=(const FileCloser&) = delete;
  } closer{file};
  LARGE_INTEGER knownSize{};
  if (GetFileSizeEx(file, &knownSize) && knownSize.QuadPart > 0 &&
      static_cast<uint64_t>(knownSize.QuadPart) > maxBytes) {
    return {FileReadStatus::TooLarge, {}};
  }
  std::string out;
  if (knownSize.QuadPart > 0) {
    out.reserve(static_cast<size_t>(knownSize.QuadPart));
  }
  std::array<char, size_t{16} * 1024> chunk{};
  for (;;) {
    const size_t remaining = maxBytes - out.size();
    const DWORD toRead = static_cast<DWORD>(std::min(chunk.size(), remaining + 1));
    DWORD got = 0;
    if (!ReadFile(file, chunk.data(), toRead, &got, nullptr)) {
      return {FileReadStatus::Error, {}};
    }
    if (got == 0) {
      break;
    }
    if (static_cast<size_t>(got) > remaining) {
      return {FileReadStatus::TooLarge, {}};
    }
    out.append(chunk.data(), static_cast<size_t>(got));
  }
  return {FileReadStatus::Ok, std::move(out)};
#else
  int fd = -1;
  for (;;) {
    fd = ::open(path.c_str(), O_RDONLY | O_CLOEXEC);
    if (fd >= 0) {
      break;
    }
    if (errno == EINTR) {
      continue;
    }
    if (errno == ENOENT || errno == ENOTDIR) {
      return {FileReadStatus::NotFound, {}};
    }
    return {FileReadStatus::Error, {}};
  }
  // Thread affinity: stack-scoped RAII closer on the calling thread.
  struct FdCloser {
    int fd;
    explicit FdCloser(int f) : fd(f) {}
    ~FdCloser() { ::close(fd); }
    FdCloser(const FdCloser&) = delete;
    FdCloser& operator=(const FdCloser&) = delete;
  } closer{fd};
  struct stat st{};
  if (::fstat(fd, &st) != 0 || !S_ISREG(st.st_mode)) {
    return {FileReadStatus::Error, {}};
  }
  if (st.st_size > 0 && static_cast<uint64_t>(st.st_size) > maxBytes) {
    return {FileReadStatus::TooLarge, {}};
  }
  std::string out;
  if (st.st_size > 0) {
    out.reserve(static_cast<size_t>(st.st_size));
  }
  std::array<char, size_t{16} * 1024> chunk{};
  for (;;) {
    const size_t remaining = maxBytes - out.size();
    const size_t toRead = std::min(chunk.size(), remaining + 1);
    const ssize_t got = ::read(fd, chunk.data(), toRead);
    if (got < 0) {
      if (errno == EINTR) {
        continue;
      }
      return {FileReadStatus::Error, {}};
    }
    if (got == 0) {
      break;
    }
    if (static_cast<size_t>(got) > remaining) {
      return {FileReadStatus::TooLarge, {}};
    }
    out.append(chunk.data(), static_cast<size_t>(got));
  }
  return {FileReadStatus::Ok, std::move(out)};
#endif
}

std::optional<std::string> readWholeFile(const std::filesystem::path& path, size_t maxBytes) {
  FileReadResult result = readWholeFileResult(path, maxBytes);
  if (result.status != FileReadStatus::Ok) {
    return std::nullopt;
  }
  return std::move(result.content);
}

GenerationStamp readGenerationFile(const std::filesystem::path& path) {
  std::ifstream in(path, std::ios::binary);
  std::array<char, 16> bytes{};
  if (!in || !in.read(bytes.data(), bytes.size())) {
    return {};
  }
  if (bytes[9] != kMagic[0] || bytes[10] != kMagic[1] || bytes[11] != kMagic[2]) {
    return {};
  }
  GenerationStamp stamp;
  for (int i = 0; i < 8; ++i) {
    stamp.generation |= uint64_t{static_cast<uint8_t>(bytes[i])} << (8 * i);
  }
  stamp.state = bytes[8] == 1 ? SessionState::SignedIn : SessionState::SignedOut;
  return stamp;
}

bool writeGenerationFile(const std::filesystem::path& path, GenerationStamp stamp) {
  std::array<char, 16> bytes{};
  for (int i = 0; i < 8; ++i) {
    bytes[i] = static_cast<char>((stamp.generation >> (8 * i)) & 0xff);
  }
  bytes[8] = stamp.state == SessionState::SignedIn ? 1 : 0;
  bytes[9] = kMagic[0];
  bytes[10] = kMagic[1];
  bytes[11] = kMagic[2];
  return writeFileAtomically(path, std::string_view(bytes.data(), bytes.size()));
}

} // namespace nodetool::account
