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
#include <fstream>
#include <limits>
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
#include <cwctype>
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
constexpr std::size_t kMaxSettingsYamlBytes = std::size_t{64} * std::size_t{1024};
constexpr std::string_view kReadyMarker = "NODETOOL_STDIO_READY";
constexpr std::string_view kMissingRuntimePrefix = "MISSING_RUNTIME:python:";
constexpr auto kDefaultWriteStallTimeout = std::chrono::seconds(5);
constexpr std::size_t kWsFrameOverheadBytes = 16U;

#if defined(_WIN32)
std::optional<std::wstring> utf8ToWide(std::string_view utf8) {
  if (utf8.empty()) return std::wstring();
  if (utf8.size() > static_cast<std::size_t>(std::numeric_limits<int>::max())) return std::nullopt;
  const int needed = ::MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, utf8.data(),
                                           static_cast<int>(utf8.size()), nullptr, 0);
  if (needed <= 0) return std::nullopt;
  std::wstring wide(static_cast<std::size_t>(needed), L'\0');
  const int written = ::MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, utf8.data(),
                                            static_cast<int>(utf8.size()), wide.data(), needed);
  if (written != needed) return std::nullopt;
  return wide;
}

struct WideCaseInsensitiveLess {
  bool operator()(const std::wstring& a, const std::wstring& b) const noexcept {
    const std::size_t n = std::min(a.size(), b.size());
    for (std::size_t i = 0; i < n; ++i) {
      const wint_t ca = std::towlower(static_cast<wint_t>(a[i]));
      const wint_t cb = std::towlower(static_cast<wint_t>(b[i]));
      if (ca != cb) return ca < cb;
    }
    return a.size() < b.size();
  }
};

struct WindowsEnvStringsDeleter {
  void operator()(wchar_t* block) const noexcept {
    if (block != nullptr) (void)::FreeEnvironmentStringsW(block);
  }
};

std::optional<std::wstring> buildWindowsEnvironmentBlock(
    const std::map<std::string, std::string>& workerEnv) {
  std::map<std::wstring, std::wstring, WideCaseInsensitiveLess> envMap;
  envMap[L"PYTORCH_CUDA_ALLOC_CONF"] = L"expandable_segments:True";

  std::unique_ptr<wchar_t, WindowsEnvStringsDeleter> rawEnv(::GetEnvironmentStringsW());
  if (rawEnv) {
    const wchar_t* p = rawEnv.get();
    while (*p != L'\0') {
      const std::wstring_view entry(p);
      // Skip leading '=' for Windows per-drive working directory entries like "=C:=C:\dir".
      const std::size_t eq = entry.find(L'=', entry.starts_with(L'=') ? 1 : 0);
      if (eq != std::wstring_view::npos && eq > 0) {
        envMap[std::wstring(entry.substr(0, eq))] = std::wstring(entry.substr(eq + 1));
      }
      p += entry.size() + 1;
    }
  }

  for (const auto& [k, v] : workerEnv) {
    auto wk = utf8ToWide(k);
    auto wv = utf8ToWide(v);
    if (!wk || !wv || wk->empty()) return std::nullopt;
    envMap[std::move(*wk)] = std::move(*wv);
  }
  envMap[L"TQDM_DISABLE"] = L"1";
  envMap[L"HF_HUB_DISABLE_PROGRESS_BARS"] = L"1";
  envMap[L"TRANSFORMERS_VERBOSITY"] = L"error";
  envMap[L"PYTHONUNBUFFERED"] = L"1";

  std::wstring block;
  for (const auto& [k, v] : envMap) {
    block.append(k);
    block.push_back(L'=');
    block.append(v);
    block.push_back(L'\0');
  }
  if (block.empty()) block.push_back(L'\0');
  block.push_back(L'\0');
  return block;
}

bool createOverlappedPipe(bool parentWrites, HANDLE& parentHandle, HANDLE& childHandle) {
  static std::atomic<std::uint64_t> nextPipeSeq{0};
  const std::uint64_t seq = ++nextPipeSeq;
  const std::wstring name = L"\\\\.\\pipe\\nodetool-pybridge-" +
                            std::to_wstring(::GetCurrentProcessId()) + L"-" + std::to_wstring(seq);
  const DWORD openMode = (parentWrites ? PIPE_ACCESS_OUTBOUND : PIPE_ACCESS_INBOUND) |
                         FILE_FLAG_OVERLAPPED | FILE_FLAG_FIRST_PIPE_INSTANCE;
  HANDLE server = ::CreateNamedPipeW(name.c_str(), openMode, PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT,
                                     1, 65536, 65536, 0, nullptr);
  if (server == INVALID_HANDLE_VALUE) {
    return false;
  }

  SECURITY_ATTRIBUTES childSa{};
  childSa.nLength = sizeof(childSa);
  childSa.bInheritHandle = TRUE;
  const DWORD clientAccess = parentWrites ? GENERIC_READ : GENERIC_WRITE;
  HANDLE client = ::CreateFileW(name.c_str(), clientAccess, 0, &childSa, OPEN_EXISTING,
                                FILE_ATTRIBUTE_NORMAL, nullptr);
  if (client == INVALID_HANDLE_VALUE) {
    ::CloseHandle(server);
    return false;
  }

  parentHandle = server;
  childHandle = client;
  return true;
}
#else
bool setNonBlockingAndCloExec(int fd) noexcept {
  if (fd < 0) return false;
  if (::fcntl(fd, F_SETFD, FD_CLOEXEC) != 0) return false;
  const int flags = ::fcntl(fd, F_GETFL, 0);
  if (flags < 0) return false;
  const unsigned int updated = static_cast<unsigned int>(flags) | static_cast<unsigned int>(O_NONBLOCK);
  return ::fcntl(fd, F_SETFL, static_cast<int>(updated)) == 0;
}

// Writes to a POSIX pipe without allowing SIGPIPE to terminate library hosts
// that leave SIGPIPE at SIG_DFL. On macOS, F_SETNOSIGPIPE is set on the fd;
// on Linux and other POSIX systems, SIGPIPE is blocked around ::write() and
// any newly generated pending SIGPIPE is drained before restoring the mask.
ssize_t writeNoSigpipe(int fd, const void* buf, std::size_t len) noexcept {
#if defined(__APPLE__)
  return ::write(fd, buf, len);
#else
  sigset_t pipeSet;
  sigemptyset(&pipeSet);
  sigaddset(&pipeSet, SIGPIPE);

  sigset_t pendingBefore;
  sigemptyset(&pendingBefore);
  const bool wasPending =
      (::sigpending(&pendingBefore) == 0) && (sigismember(&pendingBefore, SIGPIPE) == 1);

  sigset_t oldMask;
  const bool masked = (::pthread_sigmask(SIG_BLOCK, &pipeSet, &oldMask) == 0);

  const ssize_t n = ::write(fd, buf, len);
  const int savedErrno = errno;

  if (masked) {
    if (n < 0 && savedErrno == EPIPE && !wasPending) {
      struct timespec zeroTimeout{0, 0};
      while (::sigtimedwait(&pipeSet, nullptr, &zeroTimeout) < 0 && errno == EINTR) {
      }
    }
    (void)::pthread_sigmask(SIG_SETMASK, &oldMask, nullptr);
  }
  errno = savedErrno;
  return n;
#endif
}
#endif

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

// Extracts the top-level `CONDA_ENV` scalar from a NodeTool settings.yaml
// buffer. Ignores blank lines, comments, and indented keys, and supports
// optional single/double quotes and inline `#` comments.
std::optional<std::string> parseCondaEnvFromYamlText(std::string_view content) {
  std::optional<std::string> result;
  std::size_t pos = 0;
  if (content.starts_with("\xEF\xBB\xBF")) {
    pos = 3;
  }

  while (pos < content.size()) {
    const std::size_t nl = content.find('\n', pos);
    const std::size_t lineEnd = (nl == std::string_view::npos) ? content.size() : nl;
    std::string_view line = content.substr(pos, lineEnd - pos);
    pos = (nl == std::string_view::npos) ? content.size() : (nl + 1);

    if (!line.empty() && line.back() == '\r') {
      line.remove_suffix(1);
    }
    if (line.empty() || line[0] == ' ' || line[0] == '\t' || line[0] == '#') {
      continue;
    }

    std::string_view rest;
    if (line.starts_with("CONDA_ENV")) {
      rest = line.substr(9);
    } else if (line.starts_with("\"CONDA_ENV\"") || line.starts_with("'CONDA_ENV'")) {
      rest = line.substr(11);
    } else {
      continue;
    }

    while (!rest.empty() && (rest.front() == ' ' || rest.front() == '\t')) {
      rest.remove_prefix(1);
    }
    if (rest.empty() || rest.front() != ':') {
      continue;
    }
    rest.remove_prefix(1);

    while (!rest.empty() && (rest.front() == ' ' || rest.front() == '\t')) {
      rest.remove_prefix(1);
    }
    if (rest.empty() || rest.front() == '#') {
      result.reset();
      continue;
    }

    std::string value;
    if (rest.front() == '\'') {
      bool closed = false;
      std::size_t i = 1;
      while (i < rest.size()) {
        if (rest[i] == '\'') {
          if (i + 1 < rest.size() && rest[i + 1] == '\'') {
            value.push_back('\'');
            i += 2;
            continue;
          }
          closed = true;
          ++i;
          break;
        }
        value.push_back(rest[i]);
        ++i;
      }
      if (!closed) continue;
      while (i < rest.size() && (rest[i] == ' ' || rest[i] == '\t')) ++i;
      if (i < rest.size() && rest[i] != '#') continue;
    } else if (rest.front() == '"') {
      bool closed = false;
      std::size_t i = 1;
      while (i < rest.size()) {
        const char c = rest[i];
        if (c == '\\' && i + 1 < rest.size()) {
          const char next = rest[i + 1];
          switch (next) {
            case 'n': value.push_back('\n'); break;
            case 'r': value.push_back('\r'); break;
            case 't': value.push_back('\t'); break;
            default: value.push_back(next); break;
          }
          i += 2;
          continue;
        }
        if (c == '"') {
          closed = true;
          ++i;
          break;
        }
        value.push_back(c);
        ++i;
      }
      if (!closed) continue;
      while (i < rest.size() && (rest[i] == ' ' || rest[i] == '\t')) ++i;
      if (i < rest.size() && rest[i] != '#') continue;
    } else {
      std::size_t end = rest.size();
      for (std::size_t i = 0; i < rest.size(); ++i) {
        if (rest[i] == '#' && i > 0 && (rest[i - 1] == ' ' || rest[i - 1] == '\t')) {
          end = i;
          break;
        }
      }
      value = trimAscii(rest.substr(0, end));
      if (value == "~" || value == "null" || value == "Null" || value == "NULL") {
        result.reset();
        continue;
      }
    }

    value = trimAscii(value);
    if (!value.empty()) {
      result = std::move(value);
    } else {
      result.reset();
    }
  }
  return result;
}

std::optional<std::string> readCondaEnvFromSettingsYaml(const fs::path& settingsPath) {
  if (settingsPath.empty()) return std::nullopt;
  std::error_code ec;
  if (!fs::is_regular_file(settingsPath, ec) || ec) return std::nullopt;
  const std::uintmax_t fileSize = fs::file_size(settingsPath, ec);
  if (ec || fileSize == 0 || fileSize > kMaxSettingsYamlBytes) return std::nullopt;

  std::ifstream in(settingsPath, std::ios::binary);
  if (!in.is_open()) return std::nullopt;
  std::string buffer(static_cast<std::size_t>(fileSize), '\0');
  in.read(buffer.data(), static_cast<std::streamsize>(buffer.size()));
  const std::streamsize bytesRead = in.gcount();
  if (bytesRead <= 0) return std::nullopt;
  buffer.resize(static_cast<std::size_t>(bytesRead));
  return parseCondaEnvFromYamlText(buffer);
}

std::optional<std::string> readConfiguredCondaEnv() {
  std::vector<fs::path> settingsPaths;
#if defined(_WIN32)
  const std::string appData = getEnvStr("APPDATA");
  const std::string home = getEnvStr("USERPROFILE");
  if (!appData.empty()) {
    settingsPaths.push_back(fs::path(appData) / "nodetool" / "settings.yaml");
  } else if (!home.empty()) {
    settingsPaths.push_back(fs::path(home) / "nodetool" / "settings.yaml");
  }
#else
  const std::string xdgConfig = getEnvStr("XDG_CONFIG_HOME");
  if (!xdgConfig.empty()) {
    const fs::path xdgPath(xdgConfig);
    if (xdgPath.is_absolute()) {
      settingsPaths.push_back(xdgPath / "nodetool" / "settings.yaml");
    }
  }
  const std::string home = getEnvStr("HOME");
  if (!home.empty()) {
    settingsPaths.push_back(fs::path(home) / ".config" / "nodetool" / "settings.yaml");
  }
#endif
  for (const auto& settingsPath : settingsPaths) {
    if (auto configured = readCondaEnvFromSettingsYaml(settingsPath); configured.has_value()) {
      return configured;
    }
  }
  return std::nullopt;
}

fs::path defaultManagedCondaEnvDir(std::string_view host) {
#if defined(_WIN32)
  const std::string allUsers = getEnvStr("ALLUSERSPROFILE");
  if (host == "desktop" && !allUsers.empty()) {
    return fs::path(allUsers) / "nodetool" / "conda_env";
  }
  const std::string appData = getEnvStr("APPDATA");
  if (!appData.empty()) {
    return fs::path(appData) / "nodetool" / "conda_env";
  }
  const std::string home = getEnvStr("USERPROFILE");
  if (!home.empty()) {
    return fs::path(home) / "AppData" / "Roaming" / "nodetool" / "conda_env";
  }
  return {};
#else
#if !defined(__APPLE__)
  if (host == "desktop" && !getEnvStr("SUDO_USER").empty()) {
    return fs::path("/opt/nodetool/conda_env");
  }
#else
  (void)host;
#endif
  const std::string xdgData = getEnvStr("XDG_DATA_HOME");
  if (!xdgData.empty()) {
    const fs::path xdgPath(xdgData);
    if (xdgPath.is_absolute()) {
      return xdgPath / "nodetool" / "conda_env";
    }
  }
  const std::string home = getEnvStr("HOME");
  if (!home.empty()) {
    return fs::path(home) / ".local" / "share" / "nodetool" / "conda_env";
  }
  return {};
#endif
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
// - `stateMutex_` guards lifecycle flags (`ready_`, `closed_`, `everConnected_`,
//   `stdoutEnded_`, `stderrEnded_`, `disconnectNotified_`, `stderrRing_`,
//   `protocolError_`).
// - `writeMutex_` serializes writes to the child's stdin pipe.
// - `wakeMutex_` guards the non-blocking shutdown wakeup pipe (POSIX) or
//   event handle (Windows) so `close()` can unblock writers and readers
//   independently of `writeMutex_`.
// - `cleanupMutex_` serializes child teardown and reaping.
// - `stdoutThread_` and `stderrThread_` (std::jthread) read child stdout/stderr
//   via interruptible I/O and invoke `handlers_` strictly without holding any
//   mutex.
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
    if (!connected_.load(std::memory_order_acquire) ||
        abortRequested_.load(std::memory_order_acquire)) {
      error = "Not connected to Python worker";
      return false;
    }
    std::vector<std::uint8_t> encoded;
    try {
      encoded = encodeBridgeFrame(msgpackPayload, maxFrameBytes_);
    } catch (const FrameSizeError&) {
      error = std::string("Outgoing Python bridge frame exceeds max size (") +
              std::to_string(msgpackPayload.size()) + " > " +
              std::to_string(maxFrameBytes_) + ")";
      return false;
    }

    bool writeFailed = false;
    {
      std::lock_guard lock(writeMutex_);
      if (!connected_.load(std::memory_order_acquire) ||
          abortRequested_.load(std::memory_order_acquire) || !stdinOpen()) {
        error = "Not connected to Python worker";
        return false;
      }
      if (!writeAllStdin(encoded.data(), encoded.size(), error)) {
        writeFailed = true;
      }
    }
    if (writeFailed) {
      // Notify disconnect OUTSIDE writeMutex_ so other pending requests fail
      // promptly even if the stdout reader has not yet observed EOF.
      signalDisconnectOnce(error);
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
    abortRequested_.store(true, std::memory_order_release);
    signalWakeup();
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

  std::chrono::milliseconds writeStallTimeout() const noexcept {
    if (options_.executeTimeout.has_value() && options_.executeTimeout->count() > 0) {
      return std::max(std::chrono::milliseconds(250),
                      std::min<std::chrono::milliseconds>(kDefaultWriteStallTimeout, *options_.executeTimeout));
    }
    return kDefaultWriteStallTimeout;
  }

  void signalWakeup() noexcept {
    std::lock_guard lock(wakeMutex_);
#if defined(_WIN32)
    if (stopEvent_ != nullptr) {
      (void)::SetEvent(stopEvent_);
    }
#else
    if (stopWakePipe_[1] >= 0) {
      const std::uint8_t byte = 1;
      (void)writeNoSigpipe(stopWakePipe_[1], &byte, 1);
    }
#endif
  }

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
    const auto stallTimeout = writeStallTimeout();
    auto lastProgress = Clock::now();
    std::size_t written = 0;
#if defined(_WIN32)
    HANDLE ioEvent = ::CreateEventW(nullptr, TRUE, FALSE, nullptr);
    if (ioEvent == nullptr) {
      error = "Failed to allocate Windows I/O event for Python worker stdin";
      return false;
    }
    struct EventGuard {
      HANDLE h;
      ~EventGuard() {
        if (h != nullptr) ::CloseHandle(h);
      }
    } eventGuard{ioEvent};
#endif

    while (written < size) {
      if (abortRequested_.load(std::memory_order_acquire)) {
        error = "Aborted write to Python worker stdin";
        return false;
      }
#if defined(_WIN32)
      (void)::ResetEvent(ioEvent);
      OVERLAPPED ov{};
      ov.hEvent = ioEvent;
      DWORD chunk = 0;
      const DWORD toWrite = static_cast<DWORD>(std::min<std::size_t>(size - written, 1U << 20U));
      BOOL ok = ::WriteFile(stdinWrite_, data + written, toWrite, &chunk, &ov);
      if (!ok) {
        const DWORD err = ::GetLastError();
        if (err != ERROR_IO_PENDING) {
          error = "Failed to write to Python worker stdin (Windows error " + std::to_string(err) + ")";
          return false;
        }
        const auto elapsed = Clock::now() - lastProgress;
        const auto remaining = elapsed >= stallTimeout
                                   ? std::chrono::milliseconds(0)
                                   : std::chrono::duration_cast<std::chrono::milliseconds>(stallTimeout - elapsed);
        HANDLE waitHandles[2] = {ioEvent, stopEvent_};
        const DWORD count = stopEvent_ != nullptr ? 2U : 1U;
        const DWORD waitRes =
            ::WaitForMultipleObjects(count, waitHandles, FALSE, static_cast<DWORD>(remaining.count()));
        if (waitRes != WAIT_OBJECT_0) {
          (void)::CancelIoEx(stdinWrite_, &ov);
          DWORD ignored = 0;
          (void)::GetOverlappedResult(stdinWrite_, &ov, &ignored, TRUE);
          if (waitRes == WAIT_TIMEOUT) {
            error = "Timed out writing to Python worker stdin";
          } else {
            error = "Aborted write to Python worker stdin";
          }
          return false;
        }
        if (!::GetOverlappedResult(stdinWrite_, &ov, &chunk, FALSE)) {
          error = "Failed to write to Python worker stdin (Windows error " +
                  std::to_string(::GetLastError()) + ")";
          return false;
        }
      }
      if (chunk == 0) {
        error = "Failed to write to Python worker stdin: pipe closed";
        return false;
      }
      written += static_cast<std::size_t>(chunk);
      lastProgress = Clock::now();
#else
      const ssize_t n = writeNoSigpipe(stdinWrite_, data + written, size - written);
      if (n > 0) {
        written += static_cast<std::size_t>(n);
        lastProgress = Clock::now();
        continue;
      }
      if (n == 0) {
        error = "Failed to write to Python worker stdin: pipe closed";
        return false;
      }
      if (errno == EINTR) continue;
      if (errno != EAGAIN && errno != EWOULDBLOCK) {
        error = std::string("Failed to write to Python worker stdin: ") + std::strerror(errno);
        return false;
      }

      const auto now = Clock::now();
      if (now >= lastProgress + stallTimeout) {
        error = "Timed out writing to Python worker stdin";
        return false;
      }
      const auto remainingMs = std::chrono::duration_cast<std::chrono::milliseconds>(
                                   (lastProgress + stallTimeout) - now)
                                   .count();
      const int pollTimeout = static_cast<int>(std::max<std::int64_t>(1, remainingMs));

      std::array<struct pollfd, 2> pfds{};
      pfds[0].fd = stdinWrite_;
      pfds[0].events = POLLOUT;
      pfds[1].fd = stopWakePipe_[0];
      pfds[1].events = POLLIN;
      const nfds_t nfds = stopWakePipe_[0] >= 0 ? 2 : 1;

      const int rc = ::poll(pfds.data(), nfds, pollTimeout);
      if (rc < 0) {
        if (errno == EINTR) continue;
        error = std::string("Failed to poll Python worker stdin: ") + std::strerror(errno);
        return false;
      }
      if (rc == 0) {
        error = "Timed out writing to Python worker stdin";
        return false;
      }
      if (abortRequested_.load(std::memory_order_acquire) ||
          (nfds == 2 && pfds[1].revents != 0)) {
        error = "Aborted write to Python worker stdin";
        return false;
      }
      const auto revents = static_cast<unsigned int>(pfds[0].revents);
      constexpr unsigned int kErrMask = static_cast<unsigned int>(POLLERR) |
                                        static_cast<unsigned int>(POLLHUP) |
                                        static_cast<unsigned int>(POLLNVAL);
      if ((revents & kErrMask) != 0U &&
          (revents & static_cast<unsigned int>(POLLOUT)) == 0U) {
        error = "Failed to write to Python worker stdin: pipe closed";
        return false;
      }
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
      connected_.store(false, std::memory_order_release);
      if (everConnected_ && !closed_ && !disconnectNotified_) {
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
      everConnected_ = false;
      stdoutEnded_ = false;
      stderrEnded_ = false;
      disconnectNotified_ = false;
      protocolError_.clear();
      stderrRing_.clear();
    }
    abortRequested_.store(false, std::memory_order_release);

#if defined(_WIN32)
    HANDLE stdinRead = nullptr, stdinWrite = nullptr;
    HANDLE stdoutRead = nullptr, stdoutWrite = nullptr;
    HANDLE stderrRead = nullptr, stderrWrite = nullptr;
    auto closePipeHandles = [&]() {
      for (HANDLE h : {stdinRead, stdinWrite, stdoutRead, stdoutWrite, stderrRead, stderrWrite}) {
        if (h != nullptr) ::CloseHandle(h);
      }
    };
    if (!createOverlappedPipe(/*parentWrites=*/true, stdinWrite, stdinRead) ||
        !createOverlappedPipe(/*parentWrites=*/false, stdoutRead, stdoutWrite) ||
        !createOverlappedPipe(/*parentWrites=*/false, stderrRead, stderrWrite)) {
      closePipeHandles();
      error = "Could not create pipes for Python worker.";
      return false;
    }

    HANDLE stopEvent = ::CreateEventW(nullptr, TRUE, FALSE, nullptr);
    if (stopEvent == nullptr) {
      closePipeHandles();
      error = "Could not create wakeup event for Python worker.";
      return false;
    }

    std::string cmdLine = quoteWindowsCommandLineArg(candidate.command);
    for (const auto& arg : candidate.args) {
      cmdLine += " ";
      cmdLine += quoteWindowsCommandLineArg(arg);
    }
    auto wCmdOpt = utf8ToWide(cmdLine);
    auto wExeOpt = utf8ToWide(candidate.command);
    auto envBlockOpt = buildWindowsEnvironmentBlock(options_.workerEnv);
    if (!wCmdOpt || !wExeOpt || !envBlockOpt) {
      ::CloseHandle(stopEvent);
      closePipeHandles();
      error = "Invalid UTF-8 in Python worker command, arguments, or environment.";
      return false;
    }
    std::wstring wCmd = std::move(*wCmdOpt);
    std::wstring wExe = std::move(*wExeOpt);
    std::wstring envBlock = std::move(*envBlockOpt);

    HANDLE job = ::CreateJobObjectW(nullptr, nullptr);
    if (job != nullptr) {
      JOBOBJECT_EXTENDED_LIMIT_INFORMATION jeli{};
      jeli.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
      (void)::SetInformationJobObject(job, JobObjectExtendedLimitInformation, &jeli, sizeof(jeli));
    }

    STARTUPINFOW si{};
    si.cb = sizeof(si);
    si.dwFlags = STARTF_USESTDHANDLES;
    si.hStdInput = stdinRead;
    si.hStdOutput = stdoutWrite;
    si.hStdError = stderrWrite;
    PROCESS_INFORMATION pi{};
    const DWORD creationFlags = CREATE_NO_WINDOW | CREATE_UNICODE_ENVIRONMENT | CREATE_SUSPENDED;
    const BOOL ok = ::CreateProcessW(wExe.c_str(), wCmd.data(), nullptr, nullptr, TRUE,
                                     creationFlags, envBlock.data(), nullptr, &si, &pi);
    ::CloseHandle(stdinRead);
    ::CloseHandle(stdoutWrite);
    ::CloseHandle(stderrWrite);
    if (!ok) {
      if (job != nullptr) ::CloseHandle(job);
      ::CloseHandle(stopEvent);
      ::CloseHandle(stdinWrite);
      ::CloseHandle(stdoutRead);
      ::CloseHandle(stderrRead);
      error = "Failed to spawn Python worker (" + candidate.source + ": " + candidate.command + ")";
      return false;
    }
    if (job != nullptr && !::AssignProcessToJobObject(job, pi.hProcess)) {
      ::CloseHandle(job);
      job = nullptr;
    }
    (void)::ResumeThread(pi.hThread);
    ::CloseHandle(pi.hThread);
    childProcess_ = pi.hProcess;
    childJob_ = job;
    {
      std::lock_guard lock(wakeMutex_);
      stopEvent_ = stopEvent;
    }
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
    std::array<int, 2> wakePipe{-1, -1};
    auto closePipes = [&]() {
      for (int fd : {stdinPipe[0], stdinPipe[1], stdoutPipe[0], stdoutPipe[1],
                     stderrPipe[0], stderrPipe[1], wakePipe[0], wakePipe[1]}) {
        if (fd >= 0) (void)::close(fd);
      }
    };
    if (::pipe(stdinPipe.data()) != 0 || ::pipe(stdoutPipe.data()) != 0 ||
        ::pipe(stderrPipe.data()) != 0 || ::pipe(wakePipe.data()) != 0) {
      closePipes();
      error = std::string("Could not create pipes for Python worker: ") + std::strerror(errno);
      return false;
    }
    if (!setNonBlockingAndCloExec(stdinPipe[1]) || !setNonBlockingAndCloExec(stdoutPipe[0]) ||
        !setNonBlockingAndCloExec(stderrPipe[0]) || !setNonBlockingAndCloExec(wakePipe[0]) ||
        !setNonBlockingAndCloExec(wakePipe[1])) {
      closePipes();
      error = std::string("Could not configure pipes for Python worker: ") + std::strerror(errno);
      return false;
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
      // Place worker and any descendants it spawns in their own process group
      // so teardown can terminate the entire subtree cleanly.
      (void)::setpgid(0, 0);
      (void)::dup2(stdinPipe[0], STDIN_FILENO);
      (void)::dup2(stdoutPipe[1], STDOUT_FILENO);
      (void)::dup2(stderrPipe[1], STDERR_FILENO);
      (void)::close(stdinPipe[0]);
      (void)::close(stdinPipe[1]);
      (void)::close(stdoutPipe[0]);
      (void)::close(stdoutPipe[1]);
      (void)::close(stderrPipe[0]);
      (void)::close(stderrPipe[1]);
      (void)::close(wakePipe[0]);
      (void)::close(wakePipe[1]);
      ::execve(candidate.command.c_str(), argv.data(), envp.data());
      ::_exit(127);
    }

    (void)::setpgid(pid, pid);
    (void)::close(stdinPipe[0]);
    (void)::close(stdoutPipe[1]);
    (void)::close(stderrPipe[1]);
    childPid_ = pid;
    {
      std::lock_guard lock(wakeMutex_);
      stopWakePipe_ = wakePipe;
    }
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
    stderrThread_ = std::jthread([this](std::stop_token st) { runStderrLoop(st); });
    stdoutThread_ = std::jthread([this](std::stop_token st) { runStdoutLoop(st); });

    const auto deadline = Clock::now() + options_.startupTimeout;
    {
      std::unique_lock lock(stateMutex_);
      readyCv_.wait_until(lock, stop, deadline, [&] {
        return ready_ || closed_ || (stdoutEnded_ && stderrEnded_) || !protocolError_.empty();
      });
      if (ready_ && !closed_ && !stop.stop_requested()) {
        everConnected_ = true;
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

  // Reads up to `bufSize` bytes from a non-blocking / overlapped pipe handle,
  // waking immediately on `st.stop_requested()` or `abortRequested_`.
  // Returns > 0 on data, 0 on EOF/stop/error.
#if defined(_WIN32)
  std::size_t readPipeInterruptible(HANDLE handle,
                                    HANDLE ioEvent,
                                    void* buf,
                                    std::size_t bufSize,
                                    std::stop_token st) const {
    if (st.stop_requested() || abortRequested_.load(std::memory_order_acquire)) return 0;
    (void)::ResetEvent(ioEvent);
    OVERLAPPED ov{};
    ov.hEvent = ioEvent;
    DWORD n = 0;
    const BOOL ok = ::ReadFile(handle, buf, static_cast<DWORD>(bufSize), &n, &ov);
    if (!ok) {
      const DWORD err = ::GetLastError();
      if (err != ERROR_IO_PENDING) return 0;
      HANDLE waitHandles[2] = {ioEvent, stopEvent_};
      const DWORD count = stopEvent_ != nullptr ? 2U : 1U;
      const DWORD waitRes = ::WaitForMultipleObjects(count, waitHandles, FALSE, INFINITE);
      if (waitRes != WAIT_OBJECT_0) {
        (void)::CancelIoEx(handle, &ov);
        DWORD ignored = 0;
        (void)::GetOverlappedResult(handle, &ov, &ignored, TRUE);
        return 0;
      }
      if (!::GetOverlappedResult(handle, &ov, &n, FALSE)) {
        return 0;
      }
    }
    return static_cast<std::size_t>(n);
  }
#else
  std::size_t readPipeInterruptible(int fd, void* buf, std::size_t bufSize, std::stop_token st) const {
    for (;;) {
      if (st.stop_requested() || abortRequested_.load(std::memory_order_acquire)) return 0;
      const ssize_t n = ::read(fd, buf, bufSize);
      if (n > 0) return static_cast<std::size_t>(n);
      if (n == 0) return 0;
      if (errno == EINTR) continue;
      if (errno != EAGAIN && errno != EWOULDBLOCK) return 0;

      std::array<struct pollfd, 2> pfds{};
      pfds[0].fd = fd;
      pfds[0].events = POLLIN;
      pfds[1].fd = stopWakePipe_[0];
      pfds[1].events = POLLIN;
      const nfds_t nfds = stopWakePipe_[0] >= 0 ? 2 : 1;

      const int rc = ::poll(pfds.data(), nfds, -1);
      if (rc < 0) {
        if (errno == EINTR) continue;
        return 0;
      }
      if (st.stop_requested() || abortRequested_.load(std::memory_order_acquire) ||
          (nfds == 2 && pfds[1].revents != 0)) {
        return 0;
      }
      const auto revents = static_cast<unsigned int>(pfds[0].revents);
      constexpr unsigned int kErrMask =
          static_cast<unsigned int>(POLLERR) | static_cast<unsigned int>(POLLNVAL);
      constexpr unsigned int kReadableMask =
          static_cast<unsigned int>(POLLIN) | static_cast<unsigned int>(POLLHUP);
      if ((revents & kErrMask) != 0U && (revents & kReadableMask) == 0U) {
        return 0;
      }
    }
  }
#endif

  void runStderrLoop(std::stop_token st) {
    std::array<char, 4096> buf{};
    std::string pendingLine;
#if defined(_WIN32)
    HANDLE ioEvent = ::CreateEventW(nullptr, TRUE, FALSE, nullptr);
    struct EventGuard {
      HANDLE h;
      ~EventGuard() {
        if (h != nullptr) ::CloseHandle(h);
      }
    } eventGuard{ioEvent};
    if (ioEvent != nullptr)
#endif
    for (;;) {
#if defined(_WIN32)
      const std::size_t got = readPipeInterruptible(stderrRead_, ioEvent, buf.data(), buf.size(), st);
#else
      const std::size_t got = readPipeInterruptible(stderrRead_, buf.data(), buf.size(), st);
#endif
      if (got == 0) break;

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

  void runStdoutLoop(std::stop_token st) {
    FrameDecoder decoder(maxFrameBytes_);
    std::array<std::uint8_t, 65536> buf{};
    std::string disconnectReason;
#if defined(_WIN32)
    HANDLE ioEvent = ::CreateEventW(nullptr, TRUE, FALSE, nullptr);
    struct EventGuard {
      HANDLE h;
      ~EventGuard() {
        if (h != nullptr) ::CloseHandle(h);
      }
    } eventGuard{ioEvent};
    if (ioEvent != nullptr)
#endif
    for (;;) {
#if defined(_WIN32)
      const std::size_t got = readPipeInterruptible(stdoutRead_, ioEvent, buf.data(), buf.size(), st);
#else
      const std::size_t got = readPipeInterruptible(stdoutRead_, buf.data(), buf.size(), st);
#endif
      if (got == 0) break;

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
        abortRequested_.store(true, std::memory_order_release);
        signalWakeup();
        break;
      } catch (const std::exception& e) {
        disconnectReason = std::string("Python bridge stdout decode error: ") + e.what();
        {
          std::lock_guard lock(stateMutex_);
          protocolError_ = disconnectReason;
        }
        abortRequested_.store(true, std::memory_order_release);
        signalWakeup();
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
    std::lock_guard cleanupLock(cleanupMutex_);

    // First abort any blocked writer and interrupt both reader loops BEFORE
    // acquiring writeMutex_ or waiting on child termination.
    abortRequested_.store(true, std::memory_order_release);
    signalWakeup();
    stdoutThread_.request_stop();
    stderrThread_.request_stop();

    closeStdinPipe();

#if defined(_WIN32)
    if (childProcess_ != nullptr) {
      if (::WaitForSingleObject(childProcess_, 500) != WAIT_OBJECT_0) {
        if (childJob_ != nullptr) {
          (void)::TerminateJobObject(childJob_, 1);
        }
        (void)::TerminateProcess(childProcess_, 1);
        (void)::WaitForSingleObject(childProcess_, 1000);
      }
      if (childJob_ != nullptr) {
        // Also terminates any lingering descendants that inherited pipes.
        (void)::TerminateJobObject(childJob_, 1);
        ::CloseHandle(childJob_);
        childJob_ = nullptr;
      }
      ::CloseHandle(childProcess_);
      childProcess_ = nullptr;
    } else if (childJob_ != nullptr) {
      ::CloseHandle(childJob_);
      childJob_ = nullptr;
    }
    if (stdoutThread_.joinable() && stdoutThread_.get_id() != std::this_thread::get_id()) {
      stdoutThread_.join();
    }
    if (stderrThread_.joinable() && stderrThread_.get_id() != std::this_thread::get_id()) {
      stderrThread_.join();
    }
    if (stdoutRead_ != nullptr) {
      ::CloseHandle(stdoutRead_);
      stdoutRead_ = nullptr;
    }
    if (stderrRead_ != nullptr) {
      ::CloseHandle(stderrRead_);
      stderrRead_ = nullptr;
    }
    {
      std::lock_guard lock(wakeMutex_);
      if (stopEvent_ != nullptr) {
        ::CloseHandle(stopEvent_);
        stopEvent_ = nullptr;
      }
    }
#else
    if (childPid_ > 0) {
      const pid_t pid = childPid_;
      childPid_ = -1;
      auto childExitedNoWait = [pid]() -> bool {
        siginfo_t info{};
        info.si_pid = 0;
        const int rc = ::waitid(P_PID, static_cast<id_t>(pid), &info, WEXITED | WNOHANG | WNOWAIT);
        return rc == 0 && info.si_pid == pid;
      };

      bool exited = childExitedNoWait();
      if (!exited) {
        const auto graceDeadline = Clock::now() + std::chrono::milliseconds(400);
        while (Clock::now() < graceDeadline) {
          if (childExitedNoWait()) {
            exited = true;
            break;
          }
          std::this_thread::sleep_for(std::chrono::milliseconds(10));
        }
      }
      if (!exited) {
        (void)::kill(-pid, SIGTERM);
        (void)::kill(pid, SIGTERM);
        const auto termDeadline = Clock::now() + std::chrono::seconds(1);
        while (Clock::now() < termDeadline) {
          if (childExitedNoWait()) {
            exited = true;
            break;
          }
          std::this_thread::sleep_for(std::chrono::milliseconds(15));
        }
      }
      // Kill any remaining process group members (including descendants holding
      // stdout/stderr open) BEFORE reaping `pid` so the PGID cannot be recycled.
      (void)::kill(-pid, SIGKILL);
      if (!exited) {
        (void)::kill(pid, SIGKILL);
      }
      int status = 0;
      while (::waitpid(pid, &status, 0) < 0 && errno == EINTR) {
      }
    }
    if (stdoutThread_.joinable() && stdoutThread_.get_id() != std::this_thread::get_id()) {
      stdoutThread_.join();
    }
    if (stderrThread_.joinable() && stderrThread_.get_id() != std::this_thread::get_id()) {
      stderrThread_.join();
    }
    if (stdoutRead_ >= 0) {
      (void)::close(stdoutRead_);
      stdoutRead_ = -1;
    }
    if (stderrRead_ >= 0) {
      (void)::close(stderrRead_);
      stderrRead_ = -1;
    }
    {
      std::lock_guard lock(wakeMutex_);
      for (int& fd : stopWakePipe_) {
        if (fd >= 0) {
          (void)::close(fd);
          fd = -1;
        }
      }
    }
#endif
  }

  PythonBridgeOptions options_;
  TransportHandlers handlers_;
  std::size_t maxFrameBytes_;

  std::atomic<bool> connected_{false};
  std::atomic<bool> abortRequested_{false};

  mutable std::mutex stateMutex_;
  std::condition_variable_any readyCv_;
  bool ready_ = false;                  // guarded by stateMutex_
  bool closed_ = false;                 // guarded by stateMutex_
  bool everConnected_ = false;          // guarded by stateMutex_
  bool stdoutEnded_ = false;            // guarded by stateMutex_
  bool stderrEnded_ = false;            // guarded by stateMutex_
  bool disconnectNotified_ = false;     // guarded by stateMutex_
  std::string protocolError_;           // guarded by stateMutex_
  std::deque<std::string> stderrRing_;  // guarded by stateMutex_

  std::mutex cleanupMutex_;
  std::mutex wakeMutex_;
  std::mutex writeMutex_;
#if defined(_WIN32)
  HANDLE childProcess_ = nullptr;
  HANDLE childJob_ = nullptr;
  HANDLE stopEvent_ = nullptr;   // guarded by wakeMutex_
  HANDLE stdinWrite_ = nullptr;  // guarded by writeMutex_
  HANDLE stdoutRead_ = nullptr;
  HANDLE stderrRead_ = nullptr;
#else
  pid_t childPid_ = -1;
  std::array<int, 2> stopWakePipe_{-1, -1};  // guarded by wakeMutex_
  int stdinWrite_ = -1;                      // guarded by writeMutex_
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
    // Allow at least one maximum-sized payload plus WebSocket framing overhead.
    req.maxSendQueueBytes =
        (maxFrameBytes_ <= std::numeric_limits<std::size_t>::max() - kWsFrameOverheadBytes)
            ? (maxFrameBytes_ + kWsFrameOverheadBytes)
            : std::numeric_limits<std::size_t>::max();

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

    const auto deadline = Clock::now() + options_.startupTimeout;
    {
      std::unique_lock lock(state->mutex);
      state->cv.wait_until(lock, stop, deadline, [&] {
        return state->opened || state->failed || state->closed;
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

    const auto deadline = Clock::now() + kDefaultWriteStallTimeout;
    std::shared_ptr<CallbackState> failedState;
    for (;;) {
      std::vector<std::byte> bytes(msgpackPayload.size());
      if (!msgpackPayload.empty()) {
        std::memcpy(bytes.data(), msgpackPayload.data(), msgpackPayload.size());
      }
      bool retryBusy = false;
      {
        std::lock_guard lock(mutex_);
        if (!ws_ || !cbState_ || !cbState_->connected.load(std::memory_order_acquire)) {
          error = "Not connected to Python worker";
          return false;
        }
        const auto res = ws_.sendBinary(nodetool::Bytes(std::move(bytes)));
        if (res) return true;
        if (res.error().code == nodetool::Errc::Busy && Clock::now() < deadline) {
          retryBusy = true;
        } else {
          error = res.error().message.empty() ? std::string("WebSocket send failed") : res.error().message;
          if (res.error().code != nodetool::Errc::Busy) {
            failedState = cbState_;
          }
        }
      }
      if (retryBusy) {
        std::this_thread::sleep_for(std::chrono::milliseconds(5));
        continue;
      }
      if (failedState) {
        failedState->failOrDisconnect(error);
      }
      return false;
    }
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
        connected.store(false, std::memory_order_release);
        if (!opened) {
          failed = true;
          if (errorMessage.empty()) errorMessage = reason;
        } else if (!closed && !disconnectNotified) {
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
    std::condition_variable_any cv;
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

std::string quoteWindowsCommandLineArg(std::string_view arg) {
  if (!arg.empty() && arg.find_first_of(" \t\n\v\"") == std::string_view::npos) {
    return std::string(arg);
  }
  std::string out;
  out.reserve(arg.size() + 2);
  out.push_back('"');
  std::size_t i = 0;
  while (i < arg.size()) {
    std::size_t backslashes = 0;
    while (i < arg.size() && arg[i] == '\\') {
      ++backslashes;
      ++i;
    }
    if (i == arg.size()) {
      out.append(backslashes * 2, '\\');
    } else if (arg[i] == '"') {
      out.append(backslashes * 2 + 1, '\\');
      out.push_back('"');
      ++i;
    } else {
      out.append(backslashes, '\\');
      out.push_back(arg[i]);
      ++i;
    }
  }
  out.push_back('"');
  return out;
}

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

  // 4. Environment / configured / active Python environments.
  auto envPython = [](const fs::path& prefix) -> fs::path {
#if defined(_WIN32)
    if (isExecutableFile(prefix / "Scripts" / "python.exe")) {
      return (prefix / "Scripts" / "python.exe").lexically_normal();
    }
    return (prefix / "python.exe").lexically_normal();
#else
    return (prefix / "bin" / "python").lexically_normal();
#endif
  };
  auto condaEnvPython = [](const fs::path& prefix) -> fs::path {
#if defined(_WIN32)
    return (prefix / "python.exe").lexically_normal();
#else
    return (prefix / "bin" / "python").lexically_normal();
#endif
  };

  if (const std::string condaOverride = getEnvStr("NODETOOL_CONDA_ENV"); !condaOverride.empty()) {
    const fs::path py = condaEnvPython(condaOverride);
    if (isExecutableFile(py)) {
      pushUnique(LaunchCandidate{py.string(), defaultPythonWorkerArgs(options.extraWorkerArgs),
                                 "NODETOOL_CONDA_ENV"});
    }
  }

  if (const std::string venv = getEnvStr("VIRTUAL_ENV"); !venv.empty()) {
    const fs::path py = envPython(venv);
    if (isExecutableFile(py)) {
      pushUnique(LaunchCandidate{py.string(), defaultPythonWorkerArgs(options.extraWorkerArgs),
                                 "active VIRTUAL_ENV"});
    }
  }

  const std::string host = getEnvStr("NODETOOL_HOST");
  auto pushActiveCondaPrefix = [&]() {
    if (const std::string conda = getEnvStr("CONDA_PREFIX"); !conda.empty() && looksLikeNodeToolEnv(conda)) {
      const fs::path py = envPython(conda);
      if (isExecutableFile(py)) {
        pushUnique(LaunchCandidate{py.string(), defaultPythonWorkerArgs(options.extraWorkerArgs),
                                   "active CONDA_PREFIX"});
      }
    }
  };
  auto pushConfiguredNodeToolEnv = [&]() {
    if (host == "docker") return;
    if (const auto configuredEnv = readConfiguredCondaEnv(); configuredEnv.has_value()) {
      const fs::path py = condaEnvPython(*configuredEnv);
      if (isExecutableFile(py)) {
        pushUnique(LaunchCandidate{py.string(), defaultPythonWorkerArgs(options.extraWorkerArgs),
                                   "configured NodeTool env"});
      }
    }
    if (const fs::path defaultEnv = defaultManagedCondaEnvDir(host); !defaultEnv.empty()) {
      const fs::path py = condaEnvPython(defaultEnv);
      if (isExecutableFile(py)) {
        pushUnique(LaunchCandidate{py.string(), defaultPythonWorkerArgs(options.extraWorkerArgs),
                                   "NodeTool-managed env"});
      }
    }
  };

  if (host == "source") {
    pushActiveCondaPrefix();
    pushConfiguredNodeToolEnv();
  } else {
    pushConfiguredNodeToolEnv();
    pushActiveCondaPrefix();
  }

  // 5. NodeTool-managed Python environments (matches TS runtime-locations + python-stdio-bridge).
  std::vector<fs::path> managed;
#if defined(_WIN32)
  const std::string home = getEnvStr("USERPROFILE");
  const std::string allUsers = getEnvStr("ALLUSERSPROFILE");
  const std::string appData = getEnvStr("APPDATA");
  if (!allUsers.empty()) managed.push_back(fs::path(allUsers) / "nodetool" / "conda_env" / "python.exe");
  if (!appData.empty()) managed.push_back(fs::path(appData) / "nodetool" / "conda_env" / "python.exe");
  if (!home.empty()) {
    managed.push_back(fs::path(home) / "AppData" / "Roaming" / "nodetool" / "conda_env" / "python.exe");
    managed.push_back(fs::path(home) / "Miniconda3" / "envs" / "nodetool" / "python.exe");
    managed.push_back(fs::path(home) / "miniconda3" / "envs" / "nodetool" / "python.exe");
    managed.push_back(fs::path(home) / "Anaconda3" / "envs" / "nodetool" / "python.exe");
    managed.push_back(fs::path(home) / "anaconda3" / "envs" / "nodetool" / "python.exe");
  }
  managed.push_back(fs::path("C:\\ProgramData\\nodetool\\conda_env\\python.exe"));
#elif defined(__APPLE__)
  const std::string home = getEnvStr("HOME");
  const std::string xdgData = getEnvStr("XDG_DATA_HOME");
  if (!xdgData.empty()) {
    const fs::path xdgPath(xdgData);
    if (xdgPath.is_absolute()) {
      managed.push_back(xdgPath / "nodetool" / "conda_env" / "bin" / "python");
    }
  }
  if (!home.empty()) {
    managed.push_back(fs::path(home) / ".local" / "share" / "nodetool" / "conda_env" / "bin" / "python");
    managed.push_back(fs::path(home) / "nodetool_env" / "bin" / "python");
    managed.push_back(fs::path(home) / "miniconda3" / "envs" / "nodetool" / "bin" / "python");
    managed.push_back(fs::path(home) / "anaconda3" / "envs" / "nodetool" / "bin" / "python");
  }
#else
  const std::string home = getEnvStr("HOME");
  const std::string xdgData = getEnvStr("XDG_DATA_HOME");
  if (!xdgData.empty()) {
    const fs::path xdgPath(xdgData);
    if (xdgPath.is_absolute()) {
      managed.push_back(xdgPath / "nodetool" / "conda_env" / "bin" / "python");
    }
  }
  if (!home.empty()) {
    managed.push_back(fs::path(home) / ".local" / "share" / "nodetool" / "conda_env" / "bin" / "python");
    managed.push_back(fs::path(home) / "miniconda3" / "envs" / "nodetool" / "bin" / "python");
    managed.push_back(fs::path(home) / "anaconda3" / "envs" / "nodetool" / "bin" / "python");
  }
  managed.push_back(fs::path("/opt/nodetool/conda_env/bin/python"));
#endif
  for (const auto& py : managed) {
    const fs::path normalized = py.lexically_normal();
    if (isExecutableFile(normalized)) {
      pushUnique(LaunchCandidate{normalized.string(), defaultPythonWorkerArgs(options.extraWorkerArgs),
                                 "NodeTool-managed env"});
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
