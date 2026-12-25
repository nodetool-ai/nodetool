#include "host/exec.h"

#include "host/file_jobs.h"
#include "host/paths.h"
#include "host/root_cache.h"
#include "host/unique_fd.h"
#include "kernel/async_jobs.h"
#include "kernel/job_inputs.h"

#include <algorithm>
#include <array>
#include <cctype>
#include <cerrno>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <cwchar>
#include <filesystem>
#include <memory>
#include <stdexcept>
#include <stop_token>
#include <string>
#include <string_view>
#include <thread>
#include <unordered_map>
#include <utility>
#include <vector>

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
#include <signal.h>
#include <spawn.h>
#include <sys/wait.h>
#include <unistd.h>
#ifdef __APPLE__
#include <AvailabilityMacros.h>
#include <crt_externs.h>
#endif
#endif

using nodetool::jobs::JobCost;
using nodetool::jobs::JobExecutor;
using nodetool::jobs::JobOutcome;
using nodetool::jobs::JobPayload;
using nodetool::jobs::Reservation;
using nodetool::jobs::checkedAdd;
using nodetool::jobs::checkedMul;

#if !defined(_WIN32) && !defined(__APPLE__)
extern char** environ;
#endif

namespace gr::host {
namespace {

using Args = const std::vector<js::Value>&;

constexpr size_t kMaxOutputBytes = size_t(4) * 1024u * 1024u;
constexpr size_t kMaxArgs = 512;
constexpr size_t kMaxEnvVars = 128;
constexpr int64_t kDefaultTimeoutMs = 300000;
constexpr int64_t kMaxTimeoutMs = 3600000;
constexpr size_t kReadChunkBytes = 16384;

bool hasNul(const std::string& s) {
  return s.find('\0') != std::string::npos;
}

std::string upperAscii(std::string_view text) {
  std::string out(text);
  for (char& c : out) {
    c = char(std::toupper(static_cast<unsigned char>(c)));
  }
  return out;
}

bool isBlockedEnvKey(std::string_view key) {
  const std::string upper = upperAscii(key);
  if (upper.empty() || upper == "PATH" || upper == "IFS" || upper == "ENV" ||
      upper == "BASH_ENV" || upper == "SHELLOPTS" || upper == "PS4" ||
      upper == "COMSPEC") {
    return true;
  }
  if (upper.rfind("LD_", 0) == 0 || upper.rfind("DYLD_", 0) == 0) {
    return true;
  }
  return false;
}

bool isExecutableRegularFile(const std::string& path) {
  if (path.empty()) return false;
  std::error_code ec;
  const std::filesystem::path p(path);
  if (!p.is_absolute()) return false;
  if (!std::filesystem::is_regular_file(p, ec) || ec) return false;
#ifndef _WIN32
  if (::access(path.c_str(), X_OK) != 0) return false;
#endif
  return true;
}

// Immutable allowlist and dynamic root cache for `__host.exec`.
//
// Thread affinity: thread-safe. `programs` and `defaultCwd` are immutable after
// construction; `roots` is a thread-safe RootCache.
// Ownership: shared by the host functions and in-flight I/O lane jobs, which
// can outlive the JavaScript context.
struct ExecGrants {
  std::unordered_map<std::string, std::string> programs;
  std::string defaultCwd;
  RootCache roots;

  explicit ExecGrants(const HostOptions& options)
      : defaultCwd(!options.execScratchDir.empty() ? options.execScratchDir : options.workspaceDir),
        roots(
            [workspace = options.workspaceDir, scratch = options.execScratchDir,
             readRoots = options.readRoots, writeRoots = options.writeRoots](const RootCache::Dirs& dynamic) {
              RootCache::Dirs dirs;
              if (!scratch.empty()) dirs.emplace_back(scratch, true);
              if (!workspace.empty()) dirs.emplace_back(workspace, true);
              for (const auto& p : writeRoots) dirs.emplace_back(p, true);
              for (const auto& p : readRoots) dirs.emplace_back(p, false);
              dirs.insert(dirs.end(), dynamic.begin(), dynamic.end());
              std::vector<Root> out = canonicalRoots(dirs);
              reserveWorkspace(out, workspace);
              return out;
            },
            options.dynamicReadRoots, options.dynamicWriteRoots) {
    for (const auto& [id, binPath] : options.execPrograms) {
      if (id.empty() || binPath.empty() || hasNul(id) || hasNul(binPath)) continue;
      if (!std::filesystem::path(binPath).is_absolute()) continue;
      programs.emplace(id, binPath);
    }
  }

  std::string lookupBinary(const std::string& program) const {
    const auto it = programs.find(program);
    if (it == programs.end()) {
      throw std::runtime_error("exec: program is not granted: " + program);
    }
    if (!isExecutableRegularFile(it->second)) {
      throw std::runtime_error("exec: granted binary is unavailable: " + program);
    }
    return it->second;
  }

  std::string resolveCwd(const std::string& requested) const {
    const std::string target = requested.empty() ? defaultCwd : requested;
    if (target.empty()) {
      throw std::runtime_error("exec: no granted working directory");
    }
    const auto currentRoots = roots.current();
    const Resolved resolved = confine(*currentRoots, defaultCwd, target, Access::Read, "exec", true);
    std::error_code ec;
    if (!std::filesystem::is_directory(resolved.real, ec) || ec) {
      throw FsError("ENOTDIR", "exec", target, "working directory is not a directory");
    }
    return resolved.real;
  }
};

// Plain value inputs copied from JavaScript on the worker and moved into the
// I/O lane job.
//
// Thread affinity: none. Moved from worker to I/O lane.
struct ExecRequest {
  std::string binaryPath;
  std::vector<std::string> args;
  std::string cwd;
  std::vector<std::pair<std::string, std::string>> env;
  int64_t timeoutMs = kDefaultTimeoutMs;
  size_t maxOutputBytes = kMaxOutputBytes;
};

// Result of one subprocess execution.
//
// Thread affinity: none. Created on the I/O lane and moved to the worker.
struct ExecResult final : JobPayload {
  int exitCode = -1;
  bool timedOut = false;
  bool truncated = false;
  std::string stdoutData;
  std::string stderrData;
};

void appendBounded(std::string& dst, const char* data, size_t n, size_t cap, bool& truncated) {
  if (n == 0) return;
  if (dst.size() >= cap) {
    truncated = true;
    return;
  }
  const size_t room = cap - dst.size();
  if (n > room) truncated = true;
  dst.append(data, std::min(n, room));
}

#ifndef _WIN32

void setCloexecAndNonBlock(int fd, bool nonBlock) {
  int flags = ::fcntl(fd, F_GETFD);
  if (flags >= 0) {
    const unsigned next = static_cast<unsigned>(flags) | static_cast<unsigned>(FD_CLOEXEC);
    (void)::fcntl(fd, F_SETFD, static_cast<int>(next));
  }
  if (nonBlock) {
    int status = ::fcntl(fd, F_GETFL);
    if (status >= 0) {
      const unsigned next = static_cast<unsigned>(status) | static_cast<unsigned>(O_NONBLOCK);
      (void)::fcntl(fd, F_SETFL, static_cast<int>(next));
    }
  }
}

// RAII wrapper around posix_spawn_file_actions_t.
// Thread affinity: calling thread only.
struct SpawnActions {
  posix_spawn_file_actions_t value{};
  bool initialized = false;
  SpawnActions() {
    if (posix_spawn_file_actions_init(&value) != 0) {
      throw std::runtime_error("exec: posix_spawn_file_actions_init failed");
    }
    initialized = true;
  }
  SpawnActions(const SpawnActions&) = delete;
  SpawnActions& operator=(const SpawnActions&) = delete;
  ~SpawnActions() {
    if (initialized) (void)posix_spawn_file_actions_destroy(&value);
  }
};

// RAII wrapper around posix_spawnattr_t.
// Thread affinity: calling thread only.
struct SpawnAttr {
  posix_spawnattr_t value{};
  bool initialized = false;
  SpawnAttr() {
    if (posix_spawnattr_init(&value) != 0) {
      throw std::runtime_error("exec: posix_spawnattr_init failed");
    }
    initialized = true;
  }
  SpawnAttr(const SpawnAttr&) = delete;
  SpawnAttr& operator=(const SpawnAttr&) = delete;
  ~SpawnAttr() {
    if (initialized) (void)posix_spawnattr_destroy(&value);
  }
};

// RAII guard for a spawned child process group. Guarantees the process group
// (including any TERM-ignoring descendants) is terminated and the leader is
// reaped on any error, timeout, or cancellation exit path.
//
// Thread affinity: the I/O lane thread running this job.
struct ChildProcessGuard {
  pid_t pid = -1;
  bool leaderReaped = false;
  bool groupCleaned = false;
  int rawStatus = 0;

  ChildProcessGuard() = default;
  ChildProcessGuard(const ChildProcessGuard&) = delete;
  ChildProcessGuard& operator=(const ChildProcessGuard&) = delete;
  ~ChildProcessGuard() { killAndReap(); }

  bool pollExited() {
    if (leaderReaped || pid <= 0) return true;
    int status = 0;
    const pid_t got = ::waitpid(pid, &status, WNOHANG);
    if (got == pid) {
      rawStatus = status;
      leaderReaped = true;
      return true;
    }
    if (got < 0 && errno == ECHILD) {
      leaderReaped = true;
      return true;
    }
    return false;
  }

  bool processGroupGone() const noexcept {
    if (pid <= 0) return true;
    return ::kill(-pid, 0) < 0 && errno == ESRCH;
  }

  void reapLeaderBlocking() noexcept {
    if (leaderReaped || pid <= 0) return;
    for (;;) {
      int status = 0;
      const pid_t got = ::waitpid(pid, &status, 0);
      if (got == pid) {
        rawStatus = status;
        leaderReaped = true;
        return;
      }
      if (got < 0 && errno == EINTR) continue;
      leaderReaped = true;
      return;
    }
  }

  void killAndReap() noexcept {
    if (groupCleaned || pid <= 0) return;
    // Kill the child's entire process group (pgid == pid via POSIX_SPAWN_SETPGROUP).
    // Track group cleanup separately from leader reaping so descendants that
    // ignore SIGTERM are still escalated to SIGKILL even after the leader exits.
    (void)::kill(-pid, SIGTERM);
    const auto graceEnd = std::chrono::steady_clock::now() + std::chrono::milliseconds(150);
    while (std::chrono::steady_clock::now() < graceEnd) {
      if (!leaderReaped) (void)pollExited();
      if (leaderReaped && processGroupGone()) {
        groupCleaned = true;
        return;
      }
      std::this_thread::sleep_for(std::chrono::milliseconds(10));
    }
    (void)::kill(-pid, SIGKILL);
    reapLeaderBlocking();
    const auto killEnd = std::chrono::steady_clock::now() + std::chrono::milliseconds(500);
    while (!processGroupGone() && std::chrono::steady_clock::now() < killEnd) {
      (void)::kill(-pid, SIGKILL);
      std::this_thread::sleep_for(std::chrono::milliseconds(5));
    }
    groupCleaned = true;
  }

  void disarmAfterNormalExit() noexcept { groupCleaned = true; }

  int exitCode() const noexcept {
    if (!leaderReaped) return -1;
    if (WIFEXITED(rawStatus)) return WEXITSTATUS(rawStatus);
    if (WIFSIGNALED(rawStatus)) return 128 + WTERMSIG(rawStatus);
    return -1;
  }
};

std::vector<std::string> buildPosixEnv(const std::vector<std::pair<std::string, std::string>>& overrides) {
  std::vector<std::string> entries;
#ifdef __APPLE__
  char** base = *_NSGetEnviron();
#else
  char** base = environ;
#endif
  if (base) {
    for (char** p = base; *p != nullptr; ++p) {
      entries.emplace_back(*p);
    }
  }
  for (const auto& [key, val] : overrides) {
    const std::string prefix = key + "=";
    bool replaced = false;
    for (auto& existing : entries) {
      if (existing.rfind(prefix, 0) == 0) {
        existing = prefix + val;
        replaced = true;
        break;
      }
    }
    if (!replaced) entries.push_back(prefix + val);
  }
  return entries;
}

JobOutcome runSubprocess(const ExecRequest& req, std::stop_token stop) {
  if (stop.stop_requested()) return JobOutcome::stopped();

  int outFds[2] = {-1, -1};
  int errFds[2] = {-1, -1};
  if (::pipe(outFds) != 0) throwErrno(errno, "pipe", "stdout");
  UniqueFd stdoutRead(outFds[0]);
  UniqueFd stdoutWrite(outFds[1]);
  setCloexecAndNonBlock(stdoutRead.get(), true);
  setCloexecAndNonBlock(stdoutWrite.get(), false);

  if (::pipe(errFds) != 0) throwErrno(errno, "pipe", "stderr");
  UniqueFd stderrRead(errFds[0]);
  UniqueFd stderrWrite(errFds[1]);
  setCloexecAndNonBlock(stderrRead.get(), true);
  setCloexecAndNonBlock(stderrWrite.get(), false);

  UniqueFd devNull(::open("/dev/null", O_RDONLY | O_CLOEXEC));
  if (!devNull) throwErrno(errno, "open", "/dev/null");

  SpawnActions actions;
  if (posix_spawn_file_actions_adddup2(&actions.value, devNull.get(), STDIN_FILENO) != 0 ||
      posix_spawn_file_actions_adddup2(&actions.value, stdoutWrite.get(), STDOUT_FILENO) != 0 ||
      posix_spawn_file_actions_adddup2(&actions.value, stderrWrite.get(), STDERR_FILENO) != 0) {
    throw std::runtime_error("exec: failed to configure child stdio");
  }
#if defined(__APPLE__) && defined(__MAC_OS_X_VERSION_MIN_REQUIRED) && __MAC_OS_X_VERSION_MIN_REQUIRED >= 260000
  if (posix_spawn_file_actions_addchdir(&actions.value, req.cwd.c_str()) != 0) {
    throw std::runtime_error("exec: failed to configure working directory");
  }
#elif defined(__APPLE__)
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
  if (posix_spawn_file_actions_addchdir_np(&actions.value, req.cwd.c_str()) != 0) {
    throw std::runtime_error("exec: failed to configure working directory");
  }
#pragma clang diagnostic pop
#else
  if (posix_spawn_file_actions_addchdir_np(&actions.value, req.cwd.c_str()) != 0) {
    throw std::runtime_error("exec: failed to configure working directory");
  }
#endif

  SpawnAttr attr;
  short flags = POSIX_SPAWN_SETPGROUP;
  if (posix_spawnattr_setflags(&attr.value, flags) != 0 ||
      posix_spawnattr_setpgroup(&attr.value, 0) != 0) {
    throw std::runtime_error("exec: failed to configure child process group");
  }

  std::vector<std::string> argStorage;
  argStorage.reserve(req.args.size() + 1);
  argStorage.push_back(req.binaryPath);
  for (const auto& a : req.args) argStorage.push_back(a);
  std::vector<char*> argv;
  argv.reserve(argStorage.size() + 1);
  for (auto& a : argStorage) argv.push_back(a.data());
  argv.push_back(nullptr);

  std::vector<std::string> envStorage = buildPosixEnv(req.env);
  std::vector<char*> envp;
  envp.reserve(envStorage.size() + 1);
  for (auto& kv : envStorage) envp.push_back(kv.data());
  envp.push_back(nullptr);

  int stopFds[2] = {-1, -1};
  if (::pipe(stopFds) != 0) throwErrno(errno, "pipe", "stop");
  UniqueFd stopRead(stopFds[0]);
  UniqueFd stopWrite(stopFds[1]);
  setCloexecAndNonBlock(stopRead.get(), true);
  setCloexecAndNonBlock(stopWrite.get(), true);
  const int stopWriteFd = stopWrite.get();
  // Declared after stopWrite so ~stop_callback finishes before stopWrite closes.
  std::stop_callback onStop(stop, [stopWriteFd] {
    const char byte = 1;
    (void)::write(stopWriteFd, &byte, 1);
  });

  ChildProcessGuard child;
  const int spawnRc =
      ::posix_spawn(&child.pid, req.binaryPath.c_str(), &actions.value, &attr.value, argv.data(), envp.data());
  if (spawnRc != 0) {
    child.pid = -1;
    throwErrno(spawnRc, "posix_spawn", req.binaryPath);
  }

  // Close parent copies of child endpoints immediately so EOF arrives cleanly.
  devNull.reset();
  stdoutWrite.reset();
  stderrWrite.reset();

  auto result = std::make_unique<ExecResult>();
  const auto deadline = std::chrono::steady_clock::now() + std::chrono::milliseconds(req.timeoutMs);
  std::array<char, kReadChunkBytes> buf{};

  auto drainPipe = [&](UniqueFd& fd, std::string& dst) {
    if (!fd) return;
    // Bound each drain pass so a child flooding stdout/stderr cannot starve
    // stop-token or timeout checks in the outer loop.
    for (int chunks = 0; chunks < 8; ++chunks) {
      if (stop.stop_requested()) return;
      const ssize_t n = ::read(fd.get(), buf.data(), buf.size());
      if (n > 0) {
        appendBounded(dst, buf.data(), size_t(n), req.maxOutputBytes, result->truncated);
        continue;
      }
      if (n == 0) {
        fd.reset();
        return;
      }
      if (errno == EINTR) continue;
      if (errno == EAGAIN || errno == EWOULDBLOCK) return;
      fd.reset();
      return;
    }
  };

  while (stdoutRead || stderrRead || !child.leaderReaped) {
    if (stop.stop_requested()) {
      child.killAndReap();
      return JobOutcome::stopped();
    }
    const auto now = std::chrono::steady_clock::now();
    if (now >= deadline) {
      child.killAndReap();
      throw std::runtime_error("exec: process timed out after " + std::to_string(req.timeoutMs) + "ms");
    }
    const auto remainingMs = std::chrono::duration_cast<std::chrono::milliseconds>(deadline - now).count();
    const int waitMs = int(std::min<int64_t>(50, std::max<int64_t>(1, remainingMs)));

    std::array<struct pollfd, 3> fds{};
    nfds_t nfds = 0;
    int outIdx = -1;
    int errIdx = -1;
    if (stdoutRead) {
      outIdx = int(nfds);
      fds[nfds++] = {stdoutRead.get(), POLLIN, 0};
    }
    if (stderrRead) {
      errIdx = int(nfds);
      fds[nfds++] = {stderrRead.get(), POLLIN, 0};
    }
    fds[nfds++] = {stopRead.get(), POLLIN, 0};
    const int pollMs = (stdoutRead || stderrRead) ? waitMs : std::min(waitMs, 20);
    const int pr = ::poll(fds.data(), nfds, pollMs);
    if (pr > 0) {
      if (stop.stop_requested()) {
        child.killAndReap();
        return JobOutcome::stopped();
      }
      const unsigned mask = static_cast<unsigned>(POLLIN) | static_cast<unsigned>(POLLHUP) |
                            static_cast<unsigned>(POLLERR);
      if (outIdx >= 0 && (static_cast<unsigned>(fds[outIdx].revents) & mask) != 0u) {
        drainPipe(stdoutRead, result->stdoutData);
      }
      if (errIdx >= 0 && (static_cast<unsigned>(fds[errIdx].revents) & mask) != 0u) {
        drainPipe(stderrRead, result->stderrData);
      }
    }
    // Keep the leader unreaped while stdout/stderr pipes are still open so its
    // PID/PGID remains pinned by the kernel if a descendant holds stdio open
    // and cancellation later signals the process group.
    if (!stdoutRead && !stderrRead) {
      (void)child.pollExited();
    }
  }

  child.disarmAfterNormalExit();
  result->exitCode = child.exitCode();
  return JobOutcome::value(std::move(result));
}

#else  // _WIN32

// RAII wrapper for a Win32 HANDLE.
// Thread affinity: one thread at a time.
struct UniqueHandle {
  HANDLE handle = nullptr;
  UniqueHandle() = default;
  explicit UniqueHandle(HANDLE h) : handle(h == INVALID_HANDLE_VALUE ? nullptr : h) {}
  UniqueHandle(UniqueHandle&& other) noexcept : handle(std::exchange(other.handle, nullptr)) {}
  UniqueHandle& operator=(UniqueHandle&& other) noexcept {
    if (this != &other) {
      reset();
      handle = std::exchange(other.handle, nullptr);
    }
    return *this;
  }
  UniqueHandle(const UniqueHandle&) = delete;
  UniqueHandle& operator=(const UniqueHandle&) = delete;
  ~UniqueHandle() { reset(); }
  explicit operator bool() const { return handle != nullptr; }
  void reset() noexcept {
    if (handle != nullptr) {
      ::CloseHandle(std::exchange(handle, nullptr));
    }
  }
};

std::wstring utf8ToWide(const std::string& utf8) {
  if (utf8.empty()) return {};
  const int needed = ::MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, utf8.data(), int(utf8.size()), nullptr, 0);
  if (needed <= 0) throw std::runtime_error("exec: invalid UTF-8 string");
  std::wstring out(size_t(needed), L'\0');
  if (::MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, utf8.data(), int(utf8.size()), out.data(), needed) <= 0) {
    throw std::runtime_error("exec: UTF-8 conversion failed");
  }
  return out;
}

std::wstring quoteWindowsArg(const std::wstring& arg) {
  if (!arg.empty() && arg.find_first_of(L" \t\n\v\"") == std::wstring::npos) {
    return arg;
  }
  std::wstring out;
  out.push_back(L'"');
  size_t backslashes = 0;
  for (wchar_t c : arg) {
    if (c == L'\\') {
      ++backslashes;
    } else if (c == L'"') {
      out.append(backslashes * 2 + 1, L'\\');
      out.push_back(L'"');
      backslashes = 0;
    } else {
      if (backslashes > 0) {
        out.append(backslashes, L'\\');
        backslashes = 0;
      }
      out.push_back(c);
    }
  }
  if (backslashes > 0) out.append(backslashes * 2, L'\\');
  out.push_back(L'"');
  return out;
}

std::vector<wchar_t> buildWindowsEnvBlock(const std::vector<std::pair<std::string, std::string>>& overrides) {
  if (overrides.empty()) return {};
  std::vector<std::wstring> entries;
  if (LPWCH raw = ::GetEnvironmentStringsW()) {
    struct EnvGuard {
      LPWCH ptr = nullptr;
      explicit EnvGuard(LPWCH p) noexcept : ptr(p) {}
      EnvGuard(const EnvGuard&) = delete;
      EnvGuard& operator=(const EnvGuard&) = delete;
      ~EnvGuard() {
        if (ptr) ::FreeEnvironmentStringsW(ptr);
      }
    } guard{raw};
    for (const wchar_t* p = raw; *p != L'\0'; p += std::wcslen(p) + 1) {
      entries.emplace_back(p);
    }
  }
  for (const auto& [k, v] : overrides) {
    const std::wstring wk = utf8ToWide(k);
    const std::wstring wv = utf8ToWide(v);
    const std::wstring prefix = wk + L"=";
    bool replaced = false;
    for (auto& existing : entries) {
      if (existing.size() >= prefix.size() && ::_wcsnicmp(existing.c_str(), prefix.c_str(), prefix.size()) == 0) {
        existing = prefix + wv;
        replaced = true;
        break;
      }
    }
    if (!replaced) entries.push_back(prefix + wv);
  }
  std::vector<wchar_t> block;
  for (const auto& entry : entries) {
    block.insert(block.end(), entry.begin(), entry.end());
    block.push_back(L'\0');
  }
  block.push_back(L'\0');
  return block;
}

JobOutcome runSubprocess(const ExecRequest& req, std::stop_token stop) {
  if (stop.stop_requested()) return JobOutcome::stopped();

  SECURITY_ATTRIBUTES sa{};
  sa.nLength = sizeof(sa);
  sa.bInheritHandle = TRUE;

  HANDLE outR = nullptr, outW = nullptr, errR = nullptr, errW = nullptr;
  if (!::CreatePipe(&outR, &outW, &sa, 0)) throw std::runtime_error("exec: CreatePipe(stdout) failed");
  UniqueHandle stdoutRead(outR);
  UniqueHandle stdoutWrite(outW);
  if (!::SetHandleInformation(stdoutRead.handle, HANDLE_FLAG_INHERIT, 0)) {
    throw std::runtime_error("exec: SetHandleInformation(stdout) failed");
  }

  if (!::CreatePipe(&errR, &errW, &sa, 0)) throw std::runtime_error("exec: CreatePipe(stderr) failed");
  UniqueHandle stderrRead(errR);
  UniqueHandle stderrWrite(errW);
  if (!::SetHandleInformation(stderrRead.handle, HANDLE_FLAG_INHERIT, 0)) {
    throw std::runtime_error("exec: SetHandleInformation(stderr) failed");
  }

  UniqueHandle nulIn(::CreateFileW(L"NUL", GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE, &sa, OPEN_EXISTING,
                                   FILE_ATTRIBUTE_NORMAL, nullptr));
  if (!nulIn) throw std::runtime_error("exec: failed to open NUL for stdin");

  UniqueHandle job(::CreateJobObjectW(nullptr, nullptr));
  if (!job) throw std::runtime_error("exec: CreateJobObjectW failed");
  JOBOBJECT_EXTENDED_LIMIT_INFORMATION info{};
  info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
  (void)::SetInformationJobObject(job.handle, JobObjectExtendedLimitInformation, &info, sizeof(info));

  const std::wstring appW = utf8ToWide(req.binaryPath);
  const std::wstring cwdW = utf8ToWide(req.cwd);
  std::wstring cmdW = quoteWindowsArg(appW);
  for (const auto& a : req.args) {
    cmdW.push_back(L' ');
    cmdW += quoteWindowsArg(utf8ToWide(a));
  }
  std::vector<wchar_t> cmdBuf(cmdW.begin(), cmdW.end());
  cmdBuf.push_back(L'\0');

  std::vector<wchar_t> envBlock = buildWindowsEnvBlock(req.env);

  STARTUPINFOW si{};
  si.cb = sizeof(si);
  si.dwFlags = STARTF_USESTDHANDLES;
  si.hStdInput = nulIn.handle;
  si.hStdOutput = stdoutWrite.handle;
  si.hStdError = stderrWrite.handle;

  PROCESS_INFORMATION pi{};
  const DWORD flags = CREATE_NO_WINDOW | CREATE_SUSPENDED | (envBlock.empty() ? 0u : CREATE_UNICODE_ENVIRONMENT);
  if (!::CreateProcessW(appW.c_str(), cmdBuf.data(), nullptr, nullptr, TRUE, flags,
                        envBlock.empty() ? nullptr : envBlock.data(), cwdW.c_str(), &si, &pi)) {
    throw std::runtime_error("exec: CreateProcessW failed for " + req.binaryPath);
  }
  UniqueHandle hProcess(pi.hProcess);
  UniqueHandle hThread(pi.hThread);
  (void)::AssignProcessToJobObject(job.handle, hProcess.handle);
  (void)::ResumeThread(hThread.handle);
  hThread.reset();

  nulIn.reset();
  stdoutWrite.reset();
  stderrWrite.reset();

  auto result = std::make_unique<ExecResult>();
  const auto deadline = std::chrono::steady_clock::now() + std::chrono::milliseconds(req.timeoutMs);
  std::array<char, kReadChunkBytes> buf{};

  auto drainAvailable = [&](UniqueHandle& pipe, std::string& dst) {
    if (!pipe) return;
    for (int chunks = 0; chunks < 8; ++chunks) {
      if (stop.stop_requested()) return;
      DWORD avail = 0;
      if (!::PeekNamedPipe(pipe.handle, nullptr, 0, nullptr, &avail, nullptr)) {
        pipe.reset();
        return;
      }
      if (avail == 0) return;
      DWORD got = 0;
      const DWORD want = DWORD(std::min<size_t>(avail, buf.size()));
      if (!::ReadFile(pipe.handle, buf.data(), want, &got, nullptr) || got == 0) {
        pipe.reset();
        return;
      }
      appendBounded(dst, buf.data(), size_t(got), req.maxOutputBytes, result->truncated);
    }
  };

  bool exited = false;
  while (!exited || stdoutRead || stderrRead) {
    if (stop.stop_requested()) {
      (void)::TerminateJobObject(job.handle, 1);
      (void)::WaitForSingleObject(hProcess.handle, 1000);
      return JobOutcome::stopped();
    }
    const auto now = std::chrono::steady_clock::now();
    if (now >= deadline) {
      (void)::TerminateJobObject(job.handle, 1);
      (void)::WaitForSingleObject(hProcess.handle, 1000);
      throw std::runtime_error("exec: process timed out after " + std::to_string(req.timeoutMs) + "ms");
    }
    drainAvailable(stdoutRead, result->stdoutData);
    drainAvailable(stderrRead, result->stderrData);
    if (!exited) {
      const auto remainingMs = std::chrono::duration_cast<std::chrono::milliseconds>(deadline - now).count();
      const DWORD waitMs = DWORD(std::min<int64_t>(25, std::max<int64_t>(1, remainingMs)));
      if (::WaitForSingleObject(hProcess.handle, waitMs) == WAIT_OBJECT_0) {
        exited = true;
      }
    } else {
      drainAvailable(stdoutRead, result->stdoutData);
      drainAvailable(stderrRead, result->stderrData);
      if (stdoutRead || stderrRead) {
        std::this_thread::sleep_for(std::chrono::milliseconds(10));
      }
    }
  }

  DWORD code = 0;
  if (::GetExitCodeProcess(hProcess.handle, &code)) {
    result->exitCode = int(code);
  }
  return JobOutcome::value(std::move(result));
}

#endif  // _WIN32

}  // namespace

void installExec(js::Engine& e, const js::Value& object, const HostOptions& options) {
  // Shared: host functions live on the engine while in-flight jobs hold a
  // reference on the I/O lane that may outlive the engine.
  auto grants = std::make_shared<ExecGrants>(options);
  auto binding = RunBinding::of(e);

  e.set(object, "has", e.function("has", 1, [grants](js::Engine& en, Args a) {
    if (a.empty() || !en.isString(a[0])) return en.boolean(false);
    const std::string program = en.toString(a[0]);
    const auto it = grants->programs.find(program);
    if (it == grants->programs.end()) return en.boolean(false);
    return en.boolean(isExecutableRegularFile(it->second));
  }));

  e.set(object, "run", e.function("run", 3, [grants, binding](js::Engine& en, Args a) {
    AsyncRun* run = binding->run();
    JobExecutor* io = binding->io();
    if (!run || !io) {
      throw std::runtime_error("__host.exec.run requires a running graph with an I/O lane");
    }
    if (a.empty() || !en.isString(a[0])) {
      throw std::invalid_argument("exec: program must be a string");
    }
    Reservation reservation = run->reserve();
    const std::string program = snapshotString(en, a[0], "exec program", reservation);
    ExecRequest req;
    req.binaryPath = grants->lookupBinary(program);

    uint64_t snapshotBytes = req.binaryPath.size();
    if (a.size() > 1 && !en.isUndefined(a[1]) && !en.isNull(a[1])) {
      if (!en.isArray(a[1])) {
        throw std::invalid_argument("exec: args must be an array of strings");
      }
      const size_t len = en.arrayLength(a[1]);
      if (len > kMaxArgs) {
        throw std::invalid_argument("exec: argument count exceeds limit");
      }
      req.args.reserve(len);
      for (size_t i = 0; i < len; ++i) {
        std::string arg = snapshotString(en, en.getIndex(a[1], i), "exec arg", reservation);
        if (hasNul(arg)) {
          throw std::invalid_argument("exec: arguments must not contain NUL bytes");
        }
        snapshotBytes = checkedAdd(snapshotBytes, arg.size());
        req.args.push_back(std::move(arg));
      }
    }

    std::string requestedCwd;
    if (a.size() > 2 && !en.isUndefined(a[2]) && !en.isNull(a[2])) {
      if (!en.isObject(a[2]) || en.isFunction(a[2]) || en.isArray(a[2])) {
        throw std::invalid_argument("exec: options must be an object");
      }
      const js::Value opts = a[2];
      const js::Value cwdVal = en.get(opts, "cwd");
      if (!en.isUndefined(cwdVal) && !en.isNull(cwdVal)) {
        requestedCwd = snapshotString(en, cwdVal, "exec cwd", reservation);
        if (hasNul(requestedCwd)) {
          throw std::invalid_argument("exec: cwd must not contain NUL bytes");
        }
      }
      const js::Value timeoutVal = en.get(opts, "timeoutMs");
      if (!en.isUndefined(timeoutVal) && !en.isNull(timeoutVal)) {
        if (!en.isNumber(timeoutVal)) {
          throw std::invalid_argument("exec: timeoutMs must be a number");
        }
        const double ms = en.toNumber(timeoutVal);
        if (!std::isfinite(ms) || ms <= 0.0) {
          throw std::invalid_argument("exec: timeoutMs must be a positive number");
        }
        req.timeoutMs = std::min<int64_t>(kMaxTimeoutMs, int64_t(std::ceil(ms)));
      }
      const js::Value capVal = en.get(opts, "maxOutputBytes");
      if (!en.isUndefined(capVal) && !en.isNull(capVal)) {
        if (!en.isNumber(capVal)) {
          throw std::invalid_argument("exec: maxOutputBytes must be a number");
        }
        const double cap = en.toNumber(capVal);
        if (!std::isfinite(cap) || cap < 1.0) {
          throw std::invalid_argument("exec: maxOutputBytes must be a positive number");
        }
        req.maxOutputBytes = size_t(std::min<double>(double(kMaxOutputBytes), std::floor(cap)));
      }
      const js::Value envVal = en.get(opts, "env");
      if (!en.isUndefined(envVal) && !en.isNull(envVal)) {
        if (!en.isObject(envVal) || en.isFunction(envVal) || en.isArray(envVal)) {
          throw std::invalid_argument("exec: env must be an object");
        }
        const auto keys = en.ownKeys(envVal);
        if (keys.size() > kMaxEnvVars) {
          throw std::invalid_argument("exec: env variable count exceeds limit");
        }
        req.env.reserve(keys.size());
        for (const auto& key : keys) {
          if (key.empty() || key.find('=') != std::string::npos || hasNul(key)) {
            throw std::invalid_argument("exec: invalid env variable name");
          }
          if (isBlockedEnvKey(key)) {
            throw std::runtime_error("exec: env variable is not allowed: " + key);
          }
          const js::Value val = en.get(envVal, key);
          if (en.isUndefined(val)) continue;
          std::string text = snapshotString(en, val, "exec env value", reservation);
          if (hasNul(text)) {
            throw std::invalid_argument("exec: env value must not contain NUL bytes");
          }
          snapshotBytes = checkedAdd(snapshotBytes, checkedAdd(key.size(), text.size()));
          req.env.emplace_back(key, std::move(text));
        }
      }
    }

    req.cwd = grants->resolveCwd(requestedCwd);
    snapshotBytes = checkedAdd(snapshotBytes, req.cwd.size());
    const uint64_t outputCap = checkedAdd(checkedMul(req.maxOutputBytes, 2), 256);
    const JobCost cost{snapshotBytes, outputCap, kReadChunkBytes * 2};

    auto job = makeCostedJob(cost, [req = std::move(req)](std::stop_token stop) {
      return runSubprocess(req, stop);
    });
    return run->submit(
        *io, std::move(job),
        [](ResultConversion& c) {
          auto* r = static_cast<ExecResult*>(c.payload());
          auto& engine = c.engine();
          const uint64_t textBytes = checkedAdd(r->stdoutData.size(), r->stderrData.size());
          if (textBytes > 0) c.chargeCopy(textBytes);
          auto out = engine.object();
          engine.set(out, "exitCode", engine.number(r->exitCode));
          engine.set(out, "stdout", engine.string(r->stdoutData));
          engine.set(out, "stderr", engine.string(r->stderrData));
          engine.set(out, "timedOut", engine.boolean(r->timedOut));
          engine.set(out, "truncated", engine.boolean(r->truncated));
          return out;
        },
        true, std::move(reservation));
  }));
}

Capability execCapability() {
  return {"exec", installExec};
}

}  // namespace gr::host
