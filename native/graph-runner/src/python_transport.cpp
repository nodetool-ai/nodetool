#include "python_transport.h"

#include "python_framing.h"

#ifdef GR_HAVE_CURL
#include <nodetool/core/result.h>
#include <nodetool/net/egress.h>
#include <nodetool/net/websocket.h>
#endif

#include <algorithm>
#include <array>
#include <atomic>
#include <cctype>
#include <charconv>
#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <deque>
#include <filesystem>
#include <mutex>
#include <optional>
#include <set>
#include <stop_token>
#include <string>
#include <string_view>
#include <thread>
#include <utility>
#include <vector>

#if defined(_WIN32)
#ifndef NOMINMAX
#define NOMINMAX
#endif
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>
#else
#include <cerrno>
#include <fcntl.h>
#include <poll.h>
#include <signal.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <unistd.h>
extern char** environ;
#endif

namespace gr::python {
namespace {

namespace fs = std::filesystem;
using Clock = std::chrono::steady_clock;

constexpr std::size_t kMaxStderrLines = 200;
constexpr std::string_view kReadyMarker = "NODETOOL_STDIO_READY";
constexpr std::string_view kMissingRuntimePrefix = "MISSING_RUNTIME:python:";

std::string trimAscii(std::string_view s) {
  std::size_t start = 0;
  while (start < s.size() && std::isspace(static_cast<unsigned char>(s[start])) != 0) ++start;
  std::size_t end = s.size();
  while (end > start && std::isspace(static_cast<unsigned char>(s[end - 1])) != 0) --end;
  return std::string(s.substr(start, end - start));
}

std::string toLowerAscii(std::string_view s) {
  std::string out(s);
  for (char& c : out) {
    if (c >= 'A' && c <= 'Z') c = static_cast<char>(c - 'A' + 'a');
  }
  return out;
}

std::string getEnvStr(const char* name) {
  const char* raw = std::getenv(name);
  return raw ? trimAscii(raw) : std::string();
}

bool isExecutableFile(const fs::path& path) {
  if (path.empty()) return false;
  std::error_code ec;
  if (!fs::is_regular_file(path, ec) || ec) return false;
#if defined(_WIN32)
  return true;
#else
  return ::access(path.c_str(), X_OK) == 0;
#endif
}

std::string findOnPath(std::string_view name) {
  if (name.empty()) return {};
  const fs::path asPath(name);
  if (asPath.has_parent_path()) {
    return isExecutableFile(asPath) ? asPath.string() : std::string();
  }
  const std::string pathEnv = getEnvStr("PATH");
  if (pathEnv.empty()) return {};
#if defined(_WIN32)
  constexpr char kSep = ';';
#else
  constexpr char kSep = ':';
#endif
  std::size_t start = 0;
  while (start <= pathEnv.size()) {
    const std::size_t sep = pathEnv.find(kSep, start);
    const std::string dir = trimAscii(
        sep == std::string::npos ? std::string_view(pathEnv).substr(start)
                                 : std::string_view(pathEnv).substr(start, sep - start));
    if (!dir.empty()) {
      const fs::path candidate = fs::path(dir) / fs::path(name);
      if (isExecutableFile(candidate)) return candidate.string();
#if defined(_WIN32)
      if (toLowerAscii(name).rfind(".exe") != name.size() - 4) {
        const fs::path withExe = fs::path(dir) / fs::path(std::string(name) + ".exe");
        if (isExecutableFile(withExe)) return withExe.string();
      }
#endif
    }
    if (sep == std::string::npos) break;
    start = sep + 1;
  }
  return {};
}

bool looksLikePythonExecutable(std::string_view command) {
  const std::string base = toLowerAscii(fs::path(command).filename().string());
  return base == "python" || base == "python3" || base == "python.exe" || base == "python3.exe" ||
         base.starts_with("python3.") || base.starts_with("python2.");
}

bool looksLikeNodeToolEnv(std::string_view envPath) {
  std::string normalized(envPath);
  std::replace(normalized.begin(), normalized.end(), '\\', '/');
  normalized = toLowerAscii(normalized);
  const std::string name = toLowerAscii(fs::path(envPath).filename().string());
  return name == "nodetool" || name == "nodetool_env" || name == "conda_env" ||
         normalized.find("/nodetool/conda_env") != std::string::npos;
}

std::vector<std::string> defaultPythonWorkerArgs(const std::vector<std::string>& extra) {
  std::vector<std::string> args{"-m", "nodetool.worker", "--stdio"};
  args.insert(args.end(), extra.begin(), extra.end());
  return args;
}

std::optional<LaunchCandidate> buildCommandCandidate(const std::string& rawCommand,
                                                     const std::vector<std::string>& explicitArgs,
                                                     const std::vector<std::string>& extraWorkerArgs,
                                                     std::string source) {
  const std::string trimmed = trimAscii(rawCommand);
  if (trimmed.empty()) return std::nullopt;

  // If explicit args are supplied, treat `rawCommand` as the exact executable.
  if (!explicitArgs.empty()) {
    std::string resolved = findOnPath(trimmed);
    if (resolved.empty()) return std::nullopt;
    return LaunchCandidate{std::move(resolved), explicitArgs, std::move(source)};
  }

  // Check if the whole string is directly an existing executable path (handles
  // paths containing spaces).
  if (std::string direct = findOnPath(trimmed); !direct.empty()) {
    std::vector<std::string> args =
        looksLikePythonExecutable(direct) ? defaultPythonWorkerArgs(extraWorkerArgs) : extraWorkerArgs;
    return LaunchCandidate{std::move(direct), std::move(args), std::move(source)};
  }

  // Otherwise tokenize as a command line (e.g. "python3 /path/to/worker.py").
  std::vector<std::string> tokens = splitCommandLine(trimmed);
  if (tokens.empty()) return std::nullopt;
  std::string resolved = findOnPath(tokens[0]);
  if (resolved.empty()) return std::nullopt;
  std::vector<std::string> args(tokens.begin() + 1, tokens.end());
  if (args.empty() && looksLikePythonExecutable(resolved)) {
    args = defaultPythonWorkerArgs(extraWorkerArgs);
  } else {
    args.insert(args.end(), extraWorkerArgs.begin(), extraWorkerArgs.end());
  }
  return LaunchCandidate{std::move(resolved), std::move(args), std::move(source)};
}

std::size_t resolveMaxFrameBytes(std::size_t configured) {
  const std::string raw = getEnvStr("NODETOOL_BRIDGE_MAX_FRAME_SIZE");
  if (!raw.empty()) {
    std::uint64_t parsed = 0;
    const auto [ptr, ec] = std::from_chars(raw.data(), raw.data() + raw.size(), parsed);
    if (ec == std::errc{} && ptr == raw.data() + raw.size() && parsed > 0) {
      return static_cast<std::size_t>(parsed);
    }
  }
  return configured > 0 ? configured : kDefaultMaxBridgeFrameSize;
}

// ---------------------------------------------------------------------------
// StdioPythonTransport
// ---------------------------------------------------------------------------

// Subprocess stdio transport using 4-byte BE length-prefixed MsgPack frames.
//
// Thread affinity: thread-safe.
// - `stateMutex_` guards lifecycle flags (`connected_`, `closed_`, `ready_`,
//   `exitedEarly_`, `exitCode_`, `stderrRing_`, `earlyError_`).
// - `writeMutex_` serializes writes to the child's stdin pipe.
// - `stdoutThread_` and `stderrThread_` (std::jthread) read child stdout/stderr
//   and invoke `handlers_` strictly without holding any mutex.
class StdioPythonTransport final : public PythonTransport {
public:
  StdioPythonTransport(PythonBridgeOptions options, TransportHandlers handlers)
      : options_(std::move(options)),
        handlers_(std::move(handlers)),
        maxFrameBytes_(resolveMaxFrameBytes(options_.maxFrameBytes)) {}

  ~StdioPythonTransport() override { close(); }
  StdioPythonTransport(const StdioPythonTransport&) = delete;
  StdioPythonTransport& operator=(const StdioPythonTransport&) = delete;
  StdioPythonTransport(StdioPythonTransport&&) = delete;
  StdioPythonTransport& operator=(StdioPythonTransport&&) = delete;

  bool start(std::stop_token stop, std::string& error) override {
    if (getEnvStr("NODETOOL_ENV") == "production" &&
        getEnvStr("NODETOOL_ALLOW_PYTHON_BRIDGE_IN_PRODUCTION") != "1") {
      error = std::string(kMissingRuntimePrefix) +
              "Local Python stdio worker is disabled in production mode.";
      return false;
    }

    const std::vector<LaunchCandidate> candidates = discoverPythonLaunchCandidates(options_);
    if (candidates.empty()) {
      std::string detail = "No Python worker executable was found.";
      if (!options_.command.empty()) {
        detail = "Python worker executable not found: " + options_.command;
      }
      error = std::string(kMissingRuntimePrefix) + detail;
      return false;
    }

    std::string lastError;
    for (const auto& candidate : candidates) {
      if (stop.stop_requested()) {
        error = "Cancelled while starting Python worker.";
        return false;
      }
      std::string attemptError;
      if (spawnAndWaitReady(candidate, stop, attemptError)) {
        return true;
      }
      lastError = std::move(attemptError);
      cleanupChild();
    }

    error = std::string(kMissingRuntimePrefix) +
            (lastError.empty() ? "Failed to start local Python worker." : lastError);
    return false;
  }

  bool sendFrame(std::span<const std::uint8_t> msgpackPayload, std::string& error) override {
    if (!connected_.load(std::memory_order_acquire)) {
      error = "Not connected to Python worker";
      return false;
    }
    std::vector<std::uint8_t> encoded;
    try {
      encoded = encodeBridgeFrame(msgpackPayload, maxFrameBytes_);
    } catch (const FrameSizeError& e) {
      error = std::string("Outgoing Python bridge frame exceeds max size (") +
              std::to_string(msgpackPayload.size()) + " > " +
              std::to_string(maxFrameBytes_) + ")";
      return false;
    }

    std::lock_guard lock(writeMutex_);
    if (!connected_.load(std::memory_order_acquire) || !stdinOpen()) {
      error = "Not connected to Python worker";
      return false;
    }
    if (!writeAllStdin(encoded.data(), encoded.size(), error)) {
      connected_.store(false, std::memory_order_release);
      return false;
    }
    return true;
  }

  void close() override {
    {
      std::lock_guard lock(stateMutex_);
      closed_ = true;
      connected_.store(false, std::memory_order_release);
    }
    readyCv_.notify_all();
    cleanupChild();
  }

  std::string recentStderrSummary(std::size_t limit) const override {
    std::lock_guard lock(stateMutex_);
    std::vector<std::string> filtered;
    filtered.reserve(std::min(limit, stderrRing_.size()));
    for (auto it = stderrRing_.rbegin(); it != stderrRing_.rend() && filtered.size() < limit; ++it) {
      if (!it->empty() && *it != kReadyMarker) {
        filtered.push_back(*it);
      }
    }
    if (filtered.empty()) return {};
    std::reverse(filtered.begin(), filtered.end());
    std::string out;
    for (std::size_t i = 0; i < filtered.size(); ++i) {
      if (i > 0) out += " | ";
      out += filtered[i];
    }
    return out;
  }

  bool isConnected() const noexcept override {
    return connected_.load(std::memory_order_acquire);
  }

private:
#if defined(_WIN32)
  bool stdinOpen() const noexcept { return stdinWrite_ != nullptr; }
#else
  bool stdinOpen() const noexcept { return stdinWrite_ >= 0; }
#endif

  void closeStdinPipe() {
    std::lock_guard lock(writeMutex_);
#if defined(_WIN32)
    if (stdinWrite_ != nullptr) {
      ::CloseHandle(stdinWrite_);
      stdinWrite_ = nullptr;
    }
#else
    if (stdinWrite_ >= 0) {
      (void)::close(stdinWrite_);
      stdinWrite_ = -1;
    }
#endif
  }

  bool writeAllStdin(const std::uint8_t* data, std::size_t size, std::string& error) {
    std::size_t written = 0;
    while (written < size) {
#if defined(_WIN32)
      DWORD chunk = 0;
      const DWORD toWrite = static_cast<DWORD>(std::min<std::size_t>(size - written, 1U << 20U));
      if (!::WriteFile(stdinWrite_, data + written, toWrite, &chunk, nullptr)) {
        error = "Failed to write to Python worker stdin (Windows error " +
                std::to_string(::GetLastError()) + ")";
        return false;
      }
      if (chunk == 0) {
        error = "Failed to write to Python worker stdin: pipe closed";
        return false;
      }
      written += static_cast<std::size_t>(chunk);
#else
      const ssize_t n = ::write(stdinWrite_, data + written, size - written);
      if (n < 0) {
        if (errno == EINTR) continue;
        error = std::string("Failed to write to Python worker stdin: ") + std::strerror(errno);
        return false;
      }
      if (n == 0) {
        error = "Failed to write to Python worker stdin: pipe closed";
        return false;
      }
      written += static_cast<std::size_t>(n);
#endif
    }
    return true;
  }

  void rememberStderrLocked(std::string_view line) {
    const std::string trimmed = trimAscii(line);
    if (trimmed.empty()) return;
    stderrRing_.push_back(trimmed);
    while (stderrRing_.size() > kMaxStderrLines) {
      stderrRing_.pop_front();
    }
  }

  void signalDisconnectOnce(std::string reason) {
    bool notify = false;
    {
      std::lock_guard lock(stateMutex_);
      const bool wasConnected = connected_.exchange(false, std::memory_order_acq_rel);
      if (wasConnected && !closed_ && !disconnectNotified_) {
        disconnectNotified_ = true;
        notify = true;
      }
    }
    if (notify && handlers_.onDisconnect) {
      handlers_.onDisconnect(std::move(reason));
    }
  }

  bool spawnAndWaitReady(const LaunchCandidate& candidate, std::stop_token stop, std::string& error) {
    {
      std::lock_guard lock(stateMutex_);
      ready_ = false;
      stdoutEnded_ = false;
      stderrEnded_ = false;
      disconnectNotified_ = false;
      protocolError_.clear();
      stderrRing_.clear();
    }

#if defined(_WIN32)
    SECURITY_ATTRIBUTES sa{};
    sa.nLength = sizeof(sa);
    sa.bInheritHandle = TRUE;

    HANDLE stdinRead = nullptr, stdinWrite = nullptr;
    HANDLE stdoutRead = nullptr, stdoutWrite = nullptr;
    HANDLE stderrRead = nullptr, stderrWrite = nullptr;
    if (!::CreatePipe(&stdinRead, &stdinWrite, &sa, 0) ||
        !::CreatePipe(&stdoutRead, &stdoutWrite, &sa, 0) ||
        !::CreatePipe(&stderrRead, &stderrWrite, &sa, 0)) {
      if (stdinRead) ::CloseHandle(stdinRead);
      if (stdinWrite) ::CloseHandle(stdinWrite);
      if (stdoutRead) ::CloseHandle(stdoutRead);
      if (stdoutWrite) ::CloseHandle(stdoutWrite);
      if (stderrRead) ::CloseHandle(stderrRead);
      if (stderrWrite) ::CloseHandle(stderrWrite);
      error = "Could not create pipes for Python worker.";
      return false;
    }
    ::SetHandleInformation(stdinWrite, HANDLE_FLAG_INHERIT, 0);
    ::SetHandleInformation(stdoutRead, HANDLE_FLAG_INHERIT, 0);
    ::SetHandleInformation(stderrRead, HANDLE_FLAG_INHERIT, 0);

    auto quoteArg = [](const std::string& a) {
      std::string q = "\"";
      for (char c : a) {
        if (c == '"') q += "\\\"";
        else q += c;
      }
      q += "\"";
      return q;
    };
    std::string cmdLine = quoteArg(candidate.command);
    for (const auto& arg : candidate.args) {
      cmdLine += " ";
      cmdLine += quoteArg(arg);
    }
    std::wstring wCmd(cmdLine.begin(), cmdLine.end());
    std::wstring wExe(candidate.command.begin(), candidate.command.end());

    STARTUPINFOW si{};
    si.cb = sizeof(si);
    si.dwFlags = STARTF_USESTDHANDLES;
    si.hStdInput = stdinRead;
    si.hStdOutput = stdoutWrite;
    si.hStdError = stderrWrite;
    PROCESS_INFORMATION pi{};
    const BOOL ok = ::CreateProcessW(wExe.c_str(), wCmd.data(), nullptr, nullptr, TRUE,
                                     CREATE_NO_WINDOW, nullptr, nullptr, &si, &pi);
    ::CloseHandle(stdinRead);
    ::CloseHandle(stdoutWrite);
    ::CloseHandle(stderrWrite);
    if (!ok) {
      ::CloseHandle(stdinWrite);
      ::CloseHandle(stdoutRead);
      ::CloseHandle(stderrRead);
      error = "Failed to spawn Python worker (" + candidate.source + ": " + candidate.command + ")";
      return false;
    }
    ::CloseHandle(pi.hThread);
    childProcess_ = pi.hProcess;
    {
      std::lock_guard lock(writeMutex_);
      stdinWrite_ = stdinWrite;
    }
    stdoutRead_ = stdoutRead;
    stderrRead_ = stderrRead;
#else
    std::array<int, 2> stdinPipe{-1, -1};
    std::array<int, 2> stdoutPipe{-1, -1};
    std::array<int, 2> stderrPipe{-1, -1};
    auto closePipes = [&]() {
      for (int fd : {stdinPipe[0], stdinPipe[1], stdoutPipe[0], stdoutPipe[1], stderrPipe[0], stderrPipe[1]}) {
        if (fd >= 0) (void)::close(fd);
      }
    };
    if (::pipe(stdinPipe.data()) != 0 || ::pipe(stdoutPipe.data()) != 0 || ::pipe(stderrPipe.data()) != 0) {
      closePipes();
      error = std::string("Could not create pipes for Python worker: ") + std::strerror(errno);
      return false;
    }
    for (int fd : {stdinPipe[1], stdoutPipe[0], stderrPipe[0]}) {
      (void)::fcntl(fd, F_SETFD, FD_CLOEXEC);
    }
#if defined(__APPLE__)
    (void)::fcntl(stdinPipe[1], F_SETNOSIGPIPE, 1);
#endif

    // Build argv and envp before fork() so child executes async-signal-safe calls only.
    std::vector<std::string> argStrings;
    argStrings.reserve(1 + candidate.args.size());
    argStrings.push_back(candidate.command);
    argStrings.insert(argStrings.end(), candidate.args.begin(), candidate.args.end());
    std::vector<char*> argv;
    argv.reserve(argStrings.size() + 1);
    for (std::string& a : argStrings) argv.push_back(a.data());
    argv.push_back(nullptr);

    std::map<std::string, std::string> envMap;
    envMap["PYTORCH_CUDA_ALLOC_CONF"] = "expandable_segments:True";
    if (environ != nullptr) {
      for (char** p = environ; *p != nullptr; ++p) {
        const std::string_view item(*p);
        const std::size_t eq = item.find('=');
        if (eq != std::string_view::npos) {
          envMap[std::string(item.substr(0, eq))] = std::string(item.substr(eq + 1));
        }
      }
    }
    for (const auto& [k, v] : options_.workerEnv) {
      envMap[k] = v;
    }
    envMap["TQDM_DISABLE"] = "1";
    envMap["HF_HUB_DISABLE_PROGRESS_BARS"] = "1";
    envMap["TRANSFORMERS_VERBOSITY"] = "error";
    envMap["PYTHONUNBUFFERED"] = "1";

    std::vector<std::string> envStrings;
    envStrings.reserve(envMap.size());
    for (const auto& [k, v] : envMap) {
      envStrings.push_back(k + "=" + v);
    }
    std::vector<char*> envp;
    envp.reserve(envStrings.size() + 1);
    for (std::string& e : envStrings) envp.push_back(e.data());
    envp.push_back(nullptr);

    const pid_t pid = ::fork();
    if (pid < 0) {
      closePipes();
      error = std::string("Could not fork Python worker: ") + std::strerror(errno);
      return false;
    }
    if (pid == 0) {
      (void)::dup2(stdinPipe[0], STDIN_FILENO);
      (void)::dup2(stdoutPipe[1], STDOUT_FILENO);
      (void)::dup2(stderrPipe[1], STDERR_FILENO);
      (void)::close(stdinPipe[0]);
      (void)::close(stdinPipe[1]);
      (void)::close(stdoutPipe[0]);
      (void)::close(stdoutPipe[1]);
      (void)::close(stderrPipe[0]);
      (void)::close(stderrPipe[1]);
      ::execve(candidate.command.c_str(), argv.data(), envp.data());
      ::_exit(127);
    }

    (void)::close(stdinPipe[0]);
    (void)::close(stdoutPipe[1]);
    (void)::close(stderrPipe[1]);
    childPid_ = pid;
    {
      std::lock_guard lock(writeMutex_);
      stdinWrite_ = stdinPipe[1];
    }
    stdoutRead_ = stdoutPipe[0];
    stderrRead_ = stderrPipe[0];
#endif

    // Start stderr and stdout reader threads (std::jthread).
    // Note: these threads are always joined in cleanupChild() before `this`
    // is destroyed, so borrowing `this` is strictly scoped to their lifetime.
    stderrThread_ = std::jthread([this](std::stop_token) { runStderrLoop(); });
    stdoutThread_ = std::jthread([this](std::stop_token) { runStdoutLoop(); });

    const auto deadline = Clock::now() + options_.startupTimeout;
    {
      std::unique_lock lock(stateMutex_);
      readyCv_.wait_until(lock, stop, deadline, [&] {
        return ready_ || closed_ || (stdoutEnded_ && stderrEnded_) || !protocolError_.empty();
      });
      if (ready_ && !closed_ && !stop.stop_requested()) {
        connected_.store(true, std::memory_order_release);
        return true;
      }
      if (stop.stop_requested()) {
        error = "Cancelled while starting Python worker.";
        return false;
      }
      if (!protocolError_.empty()) {
        error = protocolError_;
        return false;
      }
    }

    const std::string stderrSummary = recentStderrSummary(8);
    if (stderrSummary.find("unrecognized arguments:") != std::string::npos &&
        stderrSummary.find("--stdio") != std::string::npos) {
      error = "The Python worker (" + candidate.source + ": " + candidate.command +
              ") does not support --stdio. Reinstall nodetool-core.";
      return false;
    }
    if (Clock::now() >= deadline) {
      error = "Python worker did not become ready within " +
              std::to_string(options_.startupTimeout.count()) + "ms." +
              (stderrSummary.empty() ? std::string() : " Recent stderr: " + stderrSummary);
      return false;
    }
    error = stderrSummary.empty()
                ? ("Python worker (" + candidate.source + ": " + candidate.command + ") exited before startup.")
                : stderrSummary;
    return false;
  }

  void runStderrLoop() {
    std::array<char, 4096> buf{};
    std::string pendingLine;
    for (;;) {
      std::size_t got = 0;
#if defined(_WIN32)
      DWORD n = 0;
      if (!::ReadFile(stderrRead_, buf.data(), static_cast<DWORD>(buf.size()), &n, nullptr) || n == 0) {
        break;
      }
      got = static_cast<std::size_t>(n);
#else
      const ssize_t n = ::read(stderrRead_, buf.data(), buf.size());
      if (n < 0) {
        if (errno == EINTR) continue;
        break;
      }
      if (n == 0) break;
      got = static_cast<std::size_t>(n);
#endif
      const std::string chunk(buf.data(), got);
      pendingLine.append(chunk);

      bool becameReady = false;
      {
        std::lock_guard lock(stateMutex_);
        std::size_t start = 0;
        for (;;) {
          const std::size_t nl = pendingLine.find('\n', start);
          if (nl == std::string::npos) break;
          const std::string_view line(pendingLine.data() + start, nl - start);
          rememberStderrLocked(line);
          if (!ready_ && line.find(kReadyMarker) != std::string_view::npos) {
            ready_ = true;
            becameReady = true;
          }
          start = nl + 1;
        }
        if (start > 0) pendingLine.erase(0, start);
        if (!ready_ && pendingLine.find(kReadyMarker) != std::string_view::npos) {
          ready_ = true;
          becameReady = true;
        }
      }
      if (becameReady) {
        readyCv_.notify_all();
      }
      if (handlers_.onStderr) {
        handlers_.onStderr(chunk);
      }
    }

    if (!pendingLine.empty()) {
      std::lock_guard lock(stateMutex_);
      rememberStderrLocked(pendingLine);
    }
    {
      std::lock_guard lock(stateMutex_);
      stderrEnded_ = true;
    }
    readyCv_.notify_all();
  }

  void runStdoutLoop() {
    FrameDecoder decoder(maxFrameBytes_);
    std::array<std::uint8_t, 65536> buf{};
    std::string disconnectReason;
    for (;;) {
      std::size_t got = 0;
#if defined(_WIN32)
      DWORD n = 0;
      if (!::ReadFile(stdoutRead_, buf.data(), static_cast<DWORD>(buf.size()), &n, nullptr) || n == 0) {
        break;
      }
      got = static_cast<std::size_t>(n);
#else
      const ssize_t n = ::read(stdoutRead_, buf.data(), buf.size());
      if (n < 0) {
        if (errno == EINTR) continue;
        break;
      }
      if (n == 0) break;
      got = static_cast<std::size_t>(n);
#endif
      try {
        decoder.push(std::span<const std::uint8_t>(buf.data(), got),
                     [this](std::span<const std::uint8_t> payload) {
                       if (handlers_.onMessage) {
                         handlers_.onMessage(std::vector<std::uint8_t>(payload.begin(), payload.end()));
                       }
                     });
      } catch (const FrameSizeError& e) {
        const std::string stderrHint = recentStderrSummary(6);
        disconnectReason = std::string(e.what()) +
                           ". This usually means the Python worker wrote non-protocol data to stdout." +
                           (stderrHint.empty() ? std::string() : " Recent stderr: " + stderrHint);
        {
          std::lock_guard lock(stateMutex_);
          protocolError_ = disconnectReason;
        }
        closeStdinPipe();
        break;
      } catch (const std::exception& e) {
        disconnectReason = std::string("Python bridge stdout decode error: ") + e.what();
        {
          std::lock_guard lock(stateMutex_);
          protocolError_ = disconnectReason;
        }
        closeStdinPipe();
        break;
      }
    }

    {
      std::lock_guard lock(stateMutex_);
      stdoutEnded_ = true;
    }
    readyCv_.notify_all();
    if (disconnectReason.empty()) {
      const std::string stderrHint = recentStderrSummary(6);
      disconnectReason = "Python worker exited unexpectedly" +
                         (stderrHint.empty() ? std::string() : ". Recent stderr: " + stderrHint);
    }
    signalDisconnectOnce(std::move(disconnectReason));
  }

  void cleanupChild() {
    closeStdinPipe();

#if defined(_WIN32)
    if (childProcess_ != nullptr) {
      if (::WaitForSingleObject(childProcess_, 500) != WAIT_OBJECT_0) {
        (void)::TerminateProcess(childProcess_, 1);
        (void)::WaitForSingleObject(childProcess_, 1000);
      }
      ::CloseHandle(childProcess_);
      childProcess_ = nullptr;
    }
    if (stdoutThread_.joinable()) stdoutThread_.join();
    if (stderrThread_.joinable()) stderrThread_.join();
    if (stdoutRead_ != nullptr) {
      ::CloseHandle(stdoutRead_);
      stdoutRead_ = nullptr;
    }
    if (stderrRead_ != nullptr) {
      ::CloseHandle(stderrRead_);
      stderrRead_ = nullptr;
    }
#else
    if (childPid_ > 0) {
      const pid_t pid = childPid_;
      childPid_ = -1;
      int status = 0;
      bool reaped = ::waitpid(pid, &status, WNOHANG) > 0;
      if (!reaped) {
        const auto graceDeadline = Clock::now() + std::chrono::milliseconds(400);
        while (Clock::now() < graceDeadline) {
          if (::waitpid(pid, &status, WNOHANG) > 0) {
            reaped = true;
            break;
          }
          std::this_thread::sleep_for(std::chrono::milliseconds(10));
        }
      }
      if (!reaped) {
        (void)::kill(pid, SIGTERM);
        const auto termDeadline = Clock::now() + std::chrono::seconds(1);
        while (Clock::now() < termDeadline) {
          if (::waitpid(pid, &status, WNOHANG) > 0) {
            reaped = true;
            break;
          }
          std::this_thread::sleep_for(std::chrono::milliseconds(15));
        }
      }
      if (!reaped) {
        (void)::kill(pid, SIGKILL);
        while (::waitpid(pid, &status, 0) < 0 && errno == EINTR) {
        }
      }
    }
    if (stdoutThread_.joinable()) stdoutThread_.join();
    if (stderrThread_.joinable()) stderrThread_.join();
    if (stdoutRead_ >= 0) {
      (void)::close(stdoutRead_);
      stdoutRead_ = -1;
    }
    if (stderrRead_ >= 0) {
      (void)::close(stderrRead_);
      stderrRead_ = -1;
    }
#endif
  }

  PythonBridgeOptions options_;
  TransportHandlers handlers_;
  std::size_t maxFrameBytes_;

  std::atomic<bool> connected_{false};

  mutable std::mutex stateMutex_;
  std::condition_variable_any readyCv_;
  bool ready_ = false;                // guarded by stateMutex_
  bool closed_ = false;               // guarded by stateMutex_
  bool stdoutEnded_ = false;          // guarded by stateMutex_
  bool stderrEnded_ = false;          // guarded by stateMutex_
  bool disconnectNotified_ = false;   // guarded by stateMutex_
  std::string protocolError_;         // guarded by stateMutex_
  std::deque<std::string> stderrRing_;  // guarded by stateMutex_

  std::mutex writeMutex_;
#if defined(_WIN32)
  HANDLE childProcess_ = nullptr;
  HANDLE stdinWrite_ = nullptr;  // guarded by writeMutex_
  HANDLE stdoutRead_ = nullptr;
  HANDLE stderrRead_ = nullptr;
#else
  pid_t childPid_ = -1;
  int stdinWrite_ = -1;  // guarded by writeMutex_
  int stdoutRead_ = -1;
  int stderrRead_ = -1;
#endif

  std::jthread stdoutThread_;
  std::jthread stderrThread_;
};

// ---------------------------------------------------------------------------
// WebSocketPythonTransport
// ---------------------------------------------------------------------------

#ifdef GR_HAVE_CURL
// Remote WebSocket transport backed by nodetool::net::WebSocket.
// One WS binary message == one raw MsgPack frame (no 4-byte length prefix).
//
// Thread affinity: thread-safe. `mutex_` guards `ws_`, open/close status, and
// startup handshake state. Callbacks run on the WebSocket worker thread without
// holding `mutex_`.
class WebSocketPythonTransport final : public PythonTransport {
public:
  WebSocketPythonTransport(PythonBridgeOptions options, TransportHandlers handlers)
      : options_(std::move(options)),
        handlers_(std::move(handlers)),
        maxFrameBytes_(resolveMaxFrameBytes(options_.maxFrameBytes)) {}

  ~WebSocketPythonTransport() override { close(); }
  WebSocketPythonTransport(const WebSocketPythonTransport&) = delete;
  WebSocketPythonTransport& operator=(const WebSocketPythonTransport&) = delete;
  WebSocketPythonTransport(WebSocketPythonTransport&&) = delete;
  WebSocketPythonTransport& operator=(WebSocketPythonTransport&&) = delete;

  bool start(std::stop_token stop, std::string& error) override {
    if (options_.wsUrl.empty()) {
      error = "WebSocket Python transport requires wsUrl.";
      return false;
    }

    nodetool::net::WsRequest req;
    req.url = options_.wsUrl;
    if (!options_.workerToken.empty()) {
      req.headers.push_back({"Authorization", "Bearer " + options_.workerToken});
    }
    req.connectTimeout = options_.startupTimeout;
    req.maxMessageBytes = maxFrameBytes_;
    req.maxSendQueueBytes = std::min<std::size_t>(maxFrameBytes_, std::size_t{64} << 20U);

    // Allow the configured worker origin explicitly (supports loopback ws://
    // as well as remote wss:// workers).
    const std::string origin = nodetool::net::originOf(options_.wsUrl);
    if (!origin.empty()) {
      nodetool::net::OriginRule rule;
      rule.id = "python-worker";
      rule.origins.push_back(origin);
      rule.allowLoopback = true;
      rule.allowPrivateIp = true;
      nodetool::net::EgressConfig cfg;
      cfg.publicMode = nodetool::net::PublicEgressMode::Deny;
      cfg.allowedSchemes = {"ws", "wss"};
      cfg.rules.push_back(std::move(rule));
      req.egress = std::make_shared<nodetool::net::EgressPolicy>(std::move(cfg));
    }

    // Shared between the transport and the WS callbacks so callbacks never
    // capture raw `this`.
    auto state = std::make_shared<CallbackState>(handlers_);
    {
      std::lock_guard lock(mutex_);
      cbState_ = state;
    }

    nodetool::net::WsHandlers wsHandlers;
    wsHandlers.onOpen = [weak = std::weak_ptr<CallbackState>(state)](const nodetool::net::ResponseHead&) {
      if (auto s = weak.lock()) {
        {
          std::lock_guard lock(s->mutex);
          s->opened = true;
          s->connected.store(true, std::memory_order_release);
        }
        s->cv.notify_all();
      }
    };
    wsHandlers.onMessage = [weak = std::weak_ptr<CallbackState>(state)](nodetool::net::WsMessage message) {
      auto s = weak.lock();
      if (!s) return;
      const auto view = message.payload.view();
      std::vector<std::uint8_t> bytes(view.size());
      if (!view.empty()) {
        std::memcpy(bytes.data(), view.data(), view.size());
      }
      if (s->handlers.onMessage) {
        s->handlers.onMessage(std::move(bytes));
      }
    };
    wsHandlers.onClose = [weak = std::weak_ptr<CallbackState>(state)](std::uint16_t, std::string reason) {
      if (auto s = weak.lock()) {
        s->failOrDisconnect(reason.empty() ? std::string("Python worker WebSocket closed") : std::move(reason));
      }
    };
    wsHandlers.onError = [weak = std::weak_ptr<CallbackState>(state)](nodetool::Error err) {
      if (auto s = weak.lock()) {
        s->failOrDisconnect(err.message.empty() ? std::string("Python worker WebSocket error")
                                                : std::move(err.message));
      }
    };

    {
      std::lock_guard lock(mutex_);
      ws_ = nodetool::net::WebSocket::connect(std::move(req), std::move(wsHandlers), stop);
    }

    std::stop_callback stopWake(stop, [weak = std::weak_ptr<CallbackState>(state)] {
      if (auto s = weak.lock()) s->cv.notify_all();
    });

    const auto deadline = Clock::now() + options_.startupTimeout;
    {
      std::unique_lock lock(state->mutex);
      state->cv.wait_until(lock, deadline, [&] {
        return state->opened || state->failed || state->closed || stop.stop_requested();
      });
      if (state->opened && !state->failed && !state->closed && !stop.stop_requested()) {
        return true;
      }
      if (stop.stop_requested()) {
        error = "Cancelled while connecting to Python worker WebSocket.";
      } else if (!state->errorMessage.empty()) {
        error = state->errorMessage;
      } else {
        error = "Python worker WebSocket did not open within " +
                std::to_string(options_.startupTimeout.count()) + "ms (" + options_.wsUrl + ").";
      }
    }
    close();
    return false;
  }

  bool sendFrame(std::span<const std::uint8_t> msgpackPayload, std::string& error) override {
    if (msgpackPayload.size() > maxFrameBytes_) {
      error = "Outgoing Python bridge frame exceeds max size (" +
              std::to_string(msgpackPayload.size()) + " > " +
              std::to_string(maxFrameBytes_) + ")";
      return false;
    }
    std::vector<std::byte> bytes(msgpackPayload.size());
    if (!msgpackPayload.empty()) {
      std::memcpy(bytes.data(), msgpackPayload.data(), msgpackPayload.size());
    }
    std::lock_guard lock(mutex_);
    if (!ws_ || !cbState_ || !cbState_->connected.load(std::memory_order_acquire)) {
      error = "Not connected to Python worker";
      return false;
    }
    const auto res = ws_.sendBinary(nodetool::Bytes(std::move(bytes)));
    if (!res) {
      error = res.error().message.empty() ? std::string("WebSocket send failed") : res.error().message;
      return false;
    }
    return true;
  }

  void close() override {
    nodetool::net::WebSocket closing;
    std::shared_ptr<CallbackState> state;
    {
      std::lock_guard lock(mutex_);
      closing = std::move(ws_);
      state = std::move(cbState_);
    }
    if (state) {
      {
        std::lock_guard lock(state->mutex);
        state->closed = true;
        state->connected.store(false, std::memory_order_release);
      }
      state->cv.notify_all();
    }
    if (closing) {
      (void)closing.shutdown(Clock::now() + std::chrono::seconds(2));
    }
  }

  std::string recentStderrSummary(std::size_t) const override { return {}; }

  bool isConnected() const noexcept override {
    std::lock_guard lock(mutex_);
    return cbState_ && cbState_->connected.load(std::memory_order_acquire);
  }

private:
  // Shared between WebSocketPythonTransport and nodetool::net::WebSocket
  // callbacks so callbacks hold only weak_ptr and never touch destroyed state.
  // Thread affinity: thread-safe (`mutex` guards handshake and close flags).
  struct CallbackState {
    explicit CallbackState(TransportHandlers h) : handlers(std::move(h)) {}

    void failOrDisconnect(std::string reason) {
      bool notify = false;
      {
        std::lock_guard lock(mutex);
        const bool wasConnected = connected.exchange(false, std::memory_order_acq_rel);
        if (!opened) {
          failed = true;
          if (errorMessage.empty()) errorMessage = reason;
        } else if (wasConnected && !closed && !disconnectNotified) {
          disconnectNotified = true;
          notify = true;
        }
      }
      cv.notify_all();
      if (notify && handlers.onDisconnect) {
        handlers.onDisconnect(std::move(reason));
      }
    }

    TransportHandlers handlers;
    std::atomic<bool> connected{false};
    std::mutex mutex;
    std::condition_variable cv;
    bool opened = false;              // guarded by mutex
    bool failed = false;              // guarded by mutex
    bool closed = false;              // guarded by mutex
    bool disconnectNotified = false;  // guarded by mutex
    std::string errorMessage;         // guarded by mutex
  };

  PythonBridgeOptions options_;
  TransportHandlers handlers_;
  std::size_t maxFrameBytes_;
  mutable std::mutex mutex_;
  nodetool::net::WebSocket ws_;              // guarded by mutex_
  std::shared_ptr<CallbackState> cbState_;   // guarded by mutex_
};
#endif

}  // namespace

std::vector<std::string> splitCommandLine(std::string_view cmd) {
  std::vector<std::string> out;
  std::string cur;
  bool inToken = false;
  char quote = '\0';
  for (std::size_t i = 0; i < cmd.size(); ++i) {
    const char c = cmd[i];
    if (quote != '\0') {
      if (c == quote) {
        quote = '\0';
      } else if (c == '\\' && quote == '"' && i + 1 < cmd.size()) {
        cur.push_back(cmd[++i]);
      } else {
        cur.push_back(c);
      }
      continue;
    }
    if (std::isspace(static_cast<unsigned char>(c)) != 0) {
      if (inToken) {
        out.push_back(std::move(cur));
        cur.clear();
        inToken = false;
      }
      continue;
    }
    inToken = true;
    if (c == '\'' || c == '"') {
      quote = c;
    } else if (c == '\\' && i + 1 < cmd.size()) {
      cur.push_back(cmd[++i]);
    } else {
      cur.push_back(c);
    }
  }
  if (inToken) {
    out.push_back(std::move(cur));
  }
  return out;
}

std::vector<LaunchCandidate> discoverPythonLaunchCandidates(const PythonBridgeOptions& options) {
  std::vector<LaunchCandidate> candidates;
  std::set<std::string> seen;
  auto pushUnique = [&](std::optional<LaunchCandidate> candidate) {
    if (!candidate) return;
    std::string key = candidate->command;
    for (const auto& a : candidate->args) {
      key.push_back('\0');
      key += a;
    }
    if (seen.insert(key).second) {
      candidates.push_back(std::move(*candidate));
    }
  };

  // 1. Explicit command/args from options (or python:connect request).
  if (!options.command.empty()) {
    pushUnique(buildCommandCandidate(options.command, options.args, options.extraWorkerArgs, "explicit command"));
    return candidates;
  }

  // 2. NODETOOL_PYTHON_BRIDGE_CMD / NODETOOL_WORKER_CMD.
  if (const std::string cmdEnv = getEnvStr("NODETOOL_PYTHON_BRIDGE_CMD"); !cmdEnv.empty()) {
    pushUnique(buildCommandCandidate(cmdEnv, options.args, options.extraWorkerArgs, "NODETOOL_PYTHON_BRIDGE_CMD"));
    return candidates;
  }
  if (const std::string cmdEnv = getEnvStr("NODETOOL_WORKER_CMD"); !cmdEnv.empty()) {
    pushUnique(buildCommandCandidate(cmdEnv, options.args, options.extraWorkerArgs, "NODETOOL_WORKER_CMD"));
    return candidates;
  }

  // 3. NODETOOL_PYTHON.
  if (const std::string pyEnv = getEnvStr("NODETOOL_PYTHON"); !pyEnv.empty()) {
    pushUnique(buildCommandCandidate(pyEnv, options.args, options.extraWorkerArgs, "NODETOOL_PYTHON"));
    return candidates;
  }

  // 4. Active VIRTUAL_ENV / CONDA_PREFIX.
  auto envPython = [](const fs::path& prefix) -> fs::path {
#if defined(_WIN32)
    if (isExecutableFile(prefix / "Scripts" / "python.exe")) return prefix / "Scripts" / "python.exe";
    return prefix / "python.exe";
#else
    return prefix / "bin" / "python";
#endif
  };

  if (const std::string venv = getEnvStr("VIRTUAL_ENV"); !venv.empty()) {
    const fs::path py = envPython(venv);
    if (isExecutableFile(py)) {
      pushUnique(LaunchCandidate{py.string(), defaultPythonWorkerArgs(options.extraWorkerArgs), "active VIRTUAL_ENV"});
    }
  }
  if (const std::string conda = getEnvStr("CONDA_PREFIX"); !conda.empty() && looksLikeNodeToolEnv(conda)) {
    const fs::path py = envPython(conda);
    if (isExecutableFile(py)) {
      pushUnique(LaunchCandidate{py.string(), defaultPythonWorkerArgs(options.extraWorkerArgs), "active CONDA_PREFIX"});
    }
  }

  // 5. NodeTool-managed Python environments.
#if defined(_WIN32)
  const std::string home = getEnvStr("USERPROFILE");
  const std::string allUsers = getEnvStr("ALLUSERSPROFILE");
  const std::string appData = getEnvStr("APPDATA");
  std::vector<fs::path> managed;
  if (!allUsers.empty()) managed.push_back(fs::path(allUsers) / "nodetool" / "conda_env" / "python.exe");
  if (!appData.empty()) managed.push_back(fs::path(appData) / "nodetool" / "conda_env" / "python.exe");
  if (!home.empty()) {
    managed.push_back(fs::path(home) / "Miniconda3" / "envs" / "nodetool" / "python.exe");
    managed.push_back(fs::path(home) / "miniconda3" / "envs" / "nodetool" / "python.exe");
    managed.push_back(fs::path(home) / "Anaconda3" / "envs" / "nodetool" / "python.exe");
    managed.push_back(fs::path(home) / "anaconda3" / "envs" / "nodetool" / "python.exe");
  }
  managed.push_back(fs::path("C:\\ProgramData\\nodetool\\conda_env\\python.exe"));
#elif defined(__APPLE__)
  const std::string home = getEnvStr("HOME");
  std::vector<fs::path> managed;
  if (!home.empty()) {
    managed.push_back(fs::path(home) / "nodetool_env" / "bin" / "python");
    managed.push_back(fs::path(home) / "miniconda3" / "envs" / "nodetool" / "bin" / "python");
    managed.push_back(fs::path(home) / "anaconda3" / "envs" / "nodetool" / "bin" / "python");
  }
#else
  const std::string home = getEnvStr("HOME");
  std::vector<fs::path> managed;
  if (!home.empty()) {
    managed.push_back(fs::path(home) / ".local" / "share" / "nodetool" / "conda_env" / "bin" / "python");
    managed.push_back(fs::path(home) / "miniconda3" / "envs" / "nodetool" / "bin" / "python");
    managed.push_back(fs::path(home) / "anaconda3" / "envs" / "nodetool" / "bin" / "python");
  }
  managed.push_back(fs::path("/opt/nodetool/conda_env/bin/python"));
#endif
  for (const auto& py : managed) {
    if (isExecutableFile(py)) {
      pushUnique(LaunchCandidate{py.string(), defaultPythonWorkerArgs(options.extraWorkerArgs), "NodeTool-managed env"});
    }
  }

  return candidates;
}

std::unique_ptr<PythonTransport> createStdioTransport(PythonBridgeOptions options,
                                                      TransportHandlers handlers) {
  return std::make_unique<StdioPythonTransport>(std::move(options), std::move(handlers));
}

std::unique_ptr<PythonTransport> createWebSocketTransport(PythonBridgeOptions options,
                                                          TransportHandlers handlers,
                                                          std::string& error) {
#ifdef GR_HAVE_CURL
  (void)error;
  return std::make_unique<WebSocketPythonTransport>(std::move(options), std::move(handlers));
#else
  (void)options;
  (void)handlers;
  error = "WebSocket Python worker transport requires a build with libcurl/nodetool_net.";
  return nullptr;
#endif
}

}  // namespace gr::python
