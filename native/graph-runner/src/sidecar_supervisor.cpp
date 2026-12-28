#include "sidecar_supervisor.h"

#include <nodetool/daemon/transport.h>
#include <nodetool/daemon/wire/paths.h>
#include <nodetool/net/client.h>
#include <nodetool/net/egress.h>

#include <algorithm>
#include <array>
#include <cctype>
#include <cerrno>
#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <cstdlib>
#include <fstream>
#include <mutex>
#include <optional>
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
// clang-format off
#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>
#include <bcrypt.h>
// clang-format on
#include <cwchar>
#include <cwctype>
#else
#include <arpa/inet.h>
#include <fcntl.h>
#include <netinet/in.h>
#include <signal.h>
#include <sys/socket.h>
#include <sys/wait.h>
#include <unistd.h>
extern char** environ;
#endif

namespace gr::cli {
namespace {

namespace fs = std::filesystem;
namespace transport = nodetool::daemon::transport;
namespace wire = nodetool::daemon::wire;
using Clock = std::chrono::steady_clock;

constexpr auto kStartTimeout = std::chrono::seconds(30);
constexpr auto kStopTimeout = std::chrono::seconds(4);
constexpr auto kHealthTimeout = std::chrono::seconds(2);
constexpr auto kHealthPollInterval = std::chrono::milliseconds(100);

#if defined(_WIN32)
constexpr std::string_view kNodeName = "node.exe";
#else
constexpr std::string_view kNodeName = "node";
#endif

bool isExecutableFile(const fs::path& path) {
  if (path.empty()) return false;
  std::error_code ec;
  if (!fs::is_regular_file(path, ec)) return false;
#if defined(_WIN32)
  return true;
#else
  return ::access(path.c_str(), X_OK) == 0;
#endif
}

bool isRegularFile(const fs::path& path) {
  if (path.empty()) return false;
  std::error_code ec;
  return fs::is_regular_file(path, ec);
}

fs::path findOnPath(std::string_view executable) {
  const std::string pathEnv = wire::envUtf8("PATH");
  if (pathEnv.empty()) return {};
#if defined(_WIN32)
  constexpr char kSep = ';';
#else
  constexpr char kSep = ':';
#endif
  std::size_t start = 0;
  while (start <= pathEnv.size()) {
    const std::size_t end = pathEnv.find(kSep, start);
    const std::string_view entry = end == std::string::npos
                                       ? std::string_view(pathEnv).substr(start)
                                       : std::string_view(pathEnv).substr(start, end - start);
    if (!entry.empty()) {
      const fs::path candidate = wire::pathFromUtf8(entry) / wire::pathFromUtf8(executable);
      if (isExecutableFile(candidate)) return candidate;
    }
    if (end == std::string::npos) break;
    start = end + 1;
  }
  return {};
}

std::string trimAscii(std::string_view input) {
  std::size_t begin = 0;
  while (begin < input.size() && std::isspace(static_cast<unsigned char>(input[begin])) != 0) {
    ++begin;
  }
  std::size_t end = input.size();
  while (end > begin && std::isspace(static_cast<unsigned char>(input[end - 1])) != 0) {
    --end;
  }
  return std::string(input.substr(begin, end - begin));
}

fs::path backendFolder(const fs::path& selfDir) {
  if (const std::string env = trimAscii(wire::envUtf8("NT_BUNDLED_BACKEND_DIR")); !env.empty()) {
    const fs::path candidate = wire::pathFromUtf8(env);
    return candidate.is_absolute() ? candidate : fs::path();
  }
  if (selfDir.empty()) return {};
#if defined(__APPLE__)
  return selfDir.parent_path() / "Resources" / "backend";
#elif defined(_WIN32)
  return selfDir / "backend";
#else
  for (const char* app : {"nodetool-node-editor", "nodetool-timeline"}) {
    const fs::path share = selfDir.parent_path() / "share" / app / "backend";
    std::error_code ec;
    if (fs::exists(share, ec)) return share;
  }
  return selfDir / "backend";
#endif
}

struct ResolvedProgram {
  fs::path node;
  fs::path script;
  fs::path daemon;
  fs::path dataDir;
  fs::path logPath;
  std::string error;
};

ResolvedProgram resolveProgram(const SidecarSupervisorOptions& options) {
  ResolvedProgram out;
  const fs::path self = transport::selfExecutable();
  const fs::path selfDir = self.empty() ? fs::path() : self.parent_path();
  const fs::path backend = backendFolder(selfDir);

  out.dataDir = options.dataDir;
  if (out.dataDir.empty() || !out.dataDir.is_absolute()) {
    out.error = "Could not resolve an absolute NodeTool data folder for the provider sidecar.";
    return out;
  }
  out.logPath = out.dataDir / "logs" / "graph-runner-sidecar.log";

  const std::string envScript = wire::envUtf8("NT_SIDECAR_SCRIPT");
  if (!options.sidecarScript.empty()) {
    out.script = options.sidecarScript;
  } else if (!envScript.empty()) {
    out.script = wire::pathFromUtf8(envScript);
  } else if (!backend.empty() && isRegularFile(backend / "sidecar.mjs")) {
    out.script = backend / "sidecar.mjs";
  } else if (!selfDir.empty()) {
    fs::path probe = selfDir;
    for (int depth = 0; depth < 7; ++depth) {
      const fs::path candidate = probe / "packages" / "sidecar" / "dist" / "sidecar.mjs";
      if (isRegularFile(candidate)) {
        out.script = candidate;
        break;
      }
      if (!probe.has_parent_path() || probe.parent_path() == probe) break;
      probe = probe.parent_path();
    }
  }

  const fs::path bundledNode = backend.empty() ? fs::path() : (backend / "runtime" / wire::pathFromUtf8(kNodeName));
  const fs::path adjacentNode = selfDir.empty() ? fs::path() : (selfDir / wire::pathFromUtf8(kNodeName));
  if (!options.nodeBinary.empty()) {
    if (!options.nodeBinary.is_absolute()) {
      out.error = "Configured Node runtime path for the provider sidecar must be an absolute path.";
      return out;
    }
    out.node = options.nodeBinary;
  } else if (const std::string envNode = trimAscii(wire::envUtf8("NODETOOL_NODE")); !envNode.empty()) {
    const fs::path candidate = wire::pathFromUtf8(envNode);
    if (!candidate.is_absolute()) {
      out.error = "NODETOOL_NODE must be an absolute path to a Node executable.";
      return out;
    }
    if (!isExecutableFile(candidate)) {
      out.error = "NODETOOL_NODE does not point to an executable Node runtime.";
      return out;
    }
    out.node = candidate;
  } else if (isExecutableFile(bundledNode)) {
    out.node = bundledNode;
  } else if (isExecutableFile(adjacentNode)) {
    out.node = adjacentNode;
  } else if (trimAscii(wire::envUtf8("NODETOOL_ALLOW_PATH_NODE")) == "1") {
    out.node = findOnPath(kNodeName);
  }

  if (!options.daemonBinary.empty()) {
    out.daemon = options.daemonBinary;
  } else if (const std::string envDaemon = wire::envUtf8("NODETOOL_DAEMON_PATH"); !envDaemon.empty()) {
    out.daemon = wire::pathFromUtf8(envDaemon);
  } else if (!selfDir.empty()) {
    const fs::path name = wire::pathFromUtf8(transport::kDaemonExecutableName);
    const std::array<fs::path, 5> candidates{
        selfDir / name,
        selfDir.parent_path() / "Helpers" / name,
        (selfDir / ".." / ".." / "node-editor" / "build" / name).lexically_normal(),
        (selfDir / ".." / ".." / "daemon" / "build" / name).lexically_normal(),
        (selfDir / ".." / ".." / "timeline" / "build" / name).lexically_normal(),
    };
    for (const fs::path& candidate : candidates) {
      if (isExecutableFile(candidate)) {
        out.daemon = candidate;
        break;
      }
    }
  }

  if (!isRegularFile(out.script)) {
    out.error = "No provider sidecar script was found. Build packages/sidecar (npm run bundle --workspace=@nodetool-ai/sidecar) or set NT_SIDECAR_SCRIPT.";
    return out;
  }
  if (!isExecutableFile(out.node)) {
    out.error =
        "No Node runtime was found for the provider sidecar. Set NODETOOL_NODE to an absolute path "
        "(or set NODETOOL_ALLOW_PATH_NODE=1 in a development run).";
    return out;
  }
  return out;
}

std::string randomToken() {
  std::array<std::uint8_t, 32> bytes{};
#if defined(_WIN32)
  if (::BCryptGenRandom(nullptr, bytes.data(), static_cast<ULONG>(bytes.size()), BCRYPT_USE_SYSTEM_PREFERRED_RNG) != 0) {
    return {};
  }
#elif defined(__APPLE__)
  ::arc4random_buf(bytes.data(), bytes.size());
#else
  std::ifstream random("/dev/urandom", std::ios::binary);
  // NOLINTNEXTLINE(cppcoreguidelines-pro-type-reinterpret-cast): reading raw entropy bytes
  random.read(reinterpret_cast<char*>(bytes.data()), static_cast<std::streamsize>(bytes.size()));
  if (!random || random.gcount() != static_cast<std::streamsize>(bytes.size())) return {};
#endif
  static constexpr char kHex[] = "0123456789abcdef";
  std::string out;
  out.reserve(bytes.size() * 2);
  for (std::uint8_t byte : bytes) {
    out.push_back(kHex[byte >> 4U]);
    out.push_back(kHex[byte & 0x0FU]);
  }
  return out;
}

int freeLoopbackPort() {
#if defined(_WIN32)
  WSADATA wsa{};
  if (::WSAStartup(MAKEWORD(2, 2), &wsa) != 0) return 0;
  const SOCKET sock = ::socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
  if (sock == INVALID_SOCKET) return 0;
  sockaddr_in addr{};
  addr.sin_family = AF_INET;
  addr.sin_addr.s_addr = ::htonl(INADDR_LOOPBACK);
  addr.sin_port = 0;
  int port = 0;
  if (::bind(sock, reinterpret_cast<const sockaddr*>(&addr), sizeof(addr)) == 0) {
    int len = sizeof(addr);
    if (::getsockname(sock, reinterpret_cast<sockaddr*>(&addr), &len) == 0) {
      port = static_cast<int>(::ntohs(addr.sin_port));
    }
  }
  ::closesocket(sock);
  return port;
#else
  const int sock = ::socket(AF_INET, SOCK_STREAM, 0);
  if (sock < 0) return 0;
  sockaddr_in addr{};
  addr.sin_family = AF_INET;
  addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
  addr.sin_port = 0;
  int port = 0;
  // NOLINTNEXTLINE(cppcoreguidelines-pro-type-reinterpret-cast): POSIX sockaddr bind
  if (::bind(sock, reinterpret_cast<const sockaddr*>(&addr), sizeof(addr)) == 0) {
    socklen_t len = sizeof(addr);
    // NOLINTNEXTLINE(cppcoreguidelines-pro-type-reinterpret-cast): POSIX sockaddr getsockname
    if (::getsockname(sock, reinterpret_cast<sockaddr*>(&addr), &len) == 0) {
      port = static_cast<int>(ntohs(addr.sin_port));
    }
  }
  (void)::close(sock);
  return port;
#endif
}

struct ChildProcess {
#if defined(_WIN32)
  HANDLE process = nullptr;
  HANDLE stdinWrite = nullptr;
  bool running() const noexcept { return process != nullptr; }
#else
  pid_t pid = -1;
  int stdinWrite = -1;
  bool running() const noexcept { return pid > 0; }
#endif
};

std::optional<std::string> pollExited(ChildProcess& proc, const fs::path& logPath) {
  if (!proc.running()) return std::nullopt;
#if defined(_WIN32)
  const DWORD wait = ::WaitForSingleObject(proc.process, 0);
  if (wait != WAIT_OBJECT_0) return std::nullopt;
  DWORD code = 1;
  ::GetExitCodeProcess(proc.process, &code);
  ::CloseHandle(proc.process);
  proc.process = nullptr;
  if (proc.stdinWrite != nullptr) {
    ::CloseHandle(proc.stdinWrite);
    proc.stdinWrite = nullptr;
  }
  return "The provider sidecar exited with code " + std::to_string(code) + ". See " + wire::pathUtf8(logPath) + ".";
#else
  int status = 0;
  const pid_t got = ::waitpid(proc.pid, &status, WNOHANG);
  if (got <= 0) return std::nullopt;
  proc.pid = -1;
  if (proc.stdinWrite >= 0) {
    (void)::close(proc.stdinWrite);
    proc.stdinWrite = -1;
  }
  if (WIFEXITED(status)) {
    return "The provider sidecar exited with code " + std::to_string(WEXITSTATUS(status)) + ". See " +
           wire::pathUtf8(logPath) + ".";
  }
  return "The provider sidecar stopped. See " + wire::pathUtf8(logPath) + ".";
#endif
}

void stopProcess(ChildProcess& proc) {
#if defined(_WIN32)
  if (proc.stdinWrite != nullptr) {
    ::CloseHandle(proc.stdinWrite);
    proc.stdinWrite = nullptr;
  }
  if (proc.process != nullptr) {
    const DWORD wait = ::WaitForSingleObject(proc.process, static_cast<DWORD>(kStopTimeout.count() * 1000));
    if (wait != WAIT_OBJECT_0) {
      (void)::TerminateProcess(proc.process, 1);
      (void)::WaitForSingleObject(proc.process, 1000);
    }
    ::CloseHandle(proc.process);
    proc.process = nullptr;
  }
#else
  if (proc.stdinWrite >= 0) {
    (void)::close(proc.stdinWrite);
    proc.stdinWrite = -1;
  }
  if (proc.pid <= 0) return;
  const pid_t pid = proc.pid;
  proc.pid = -1;
  int status = 0;
  if (::waitpid(pid, &status, WNOHANG) > 0) return;
  (void)::kill(pid, SIGTERM);
  const auto deadline = Clock::now() + kStopTimeout;
  while (Clock::now() < deadline) {
    if (::waitpid(pid, &status, WNOHANG) > 0) return;
    std::this_thread::sleep_for(std::chrono::milliseconds(20));
  }
  (void)::kill(pid, SIGKILL);
  while (::waitpid(pid, &status, 0) < 0 && errno == EINTR) {}
#endif
}

#if !defined(_WIN32)
std::vector<std::string> buildEnv(const std::vector<std::pair<std::string, std::string>>& overrides) {
  std::vector<std::string> out;
  auto hasOverride = [&overrides](std::string_view key) {
    return std::ranges::any_of(overrides, [key](const auto& entry) { return entry.first == key; });
  };
  if (environ != nullptr) {
    for (char** p = environ; *p != nullptr; ++p) {
      const std::string_view item(*p);
      const std::size_t eq = item.find('=');
      const std::string_view key = eq == std::string_view::npos ? item : item.substr(0, eq);
      if (!hasOverride(key)) out.emplace_back(item);
    }
  }
  for (const auto& [key, value] : overrides) {
    out.push_back(key + "=" + value);
  }
  return out;
}
#endif

bool spawnSidecar(const ResolvedProgram& program, int port, const std::string& token, ChildProcess& out,
                  std::string& error) {
  std::error_code ec;
  if (program.logPath.has_parent_path()) fs::create_directories(program.logPath.parent_path(), ec);
  const fs::path compileCache = program.dataDir / "sidecar-compile-cache";

#if defined(_WIN32)
  SECURITY_ATTRIBUTES sa{};
  sa.nLength = sizeof(sa);
  sa.bInheritHandle = TRUE;
  HANDLE stdinRead = nullptr;
  HANDLE stdinWrite = nullptr;
  if (!::CreatePipe(&stdinRead, &stdinWrite, &sa, 0)) {
    error = "Could not create a stdin pipe for the provider sidecar.";
    return false;
  }
  ::SetHandleInformation(stdinWrite, HANDLE_FLAG_INHERIT, 0);

  HANDLE logHandle = ::CreateFileW(program.logPath.c_str(), FILE_APPEND_DATA, FILE_SHARE_READ | FILE_SHARE_WRITE, &sa,
                                   OPEN_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr);
  if (logHandle == INVALID_HANDLE_VALUE) {
    logHandle = ::CreateFileW(L"NUL", GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE, &sa, OPEN_EXISTING, 0, nullptr);
  }
  auto quote = [](const std::wstring& s) {
    std::wstring q = L"\"";
    for (wchar_t c : s) {
      if (c == L'"') q += L"\\\"";
      else q += c;
    }
    q += L"\"";
    return q;
  };
  std::wstring cmd = quote(program.node.wstring()) + L" " + quote(program.script.wstring()) + L" --data-dir " +
                     quote(program.dataDir.wstring()) + L" --exit-on-stdin-close";

  std::vector<std::pair<std::wstring, std::wstring>> overrides{
      {L"PORT", std::to_wstring(port)},
      {L"NODETOOL_SIDECAR_TOKEN", std::wstring(token.begin(), token.end())},
      {L"NODE_COMPILE_CACHE", compileCache.wstring()},
  };
  if (!program.daemon.empty()) {
    overrides.emplace_back(L"NODETOOL_DAEMON_PATH", program.daemon.wstring());
  }
  auto matchKey = [](const std::wstring& a, const std::wstring& b) {
    return a.size() == b.size() && std::equal(a.begin(), a.end(), b.begin(), [](wchar_t x, wchar_t y) {
             return ::towlower(x) == ::towlower(y);
           });
  };
  std::wstring envBlock;
  if (LPWCH raw = ::GetEnvironmentStringsW(); raw != nullptr) {
    for (const wchar_t* cur = raw; *cur != L'\0'; cur += std::wcslen(cur) + 1) {
      const std::wstring entry(cur);
      const std::size_t eq = entry.find(L'=');
      const std::wstring key = eq == std::wstring::npos ? entry : entry.substr(0, eq);
      const bool replaced = std::ranges::any_of(overrides, [&](const auto& o) { return matchKey(o.first, key); });
      if (!replaced) {
        envBlock += entry;
        envBlock.push_back(L'\0');
      }
    }
    ::FreeEnvironmentStringsW(raw);
  }
  for (const auto& [k, v] : overrides) {
    envBlock += k + L"=" + v;
    envBlock.push_back(L'\0');
  }
  envBlock.push_back(L'\0');

  STARTUPINFOW si{};
  si.cb = sizeof(si);
  si.dwFlags = STARTF_USESTDHANDLES;
  si.hStdInput = stdinRead;
  si.hStdOutput = logHandle;
  si.hStdError = logHandle;
  PROCESS_INFORMATION pi{};
  const std::wstring workDir = program.script.parent_path().wstring();
  const BOOL ok = ::CreateProcessW(program.node.c_str(), cmd.data(), nullptr, nullptr, TRUE,
                                   CREATE_NO_WINDOW | CREATE_UNICODE_ENVIRONMENT, envBlock.data(),
                                   workDir.empty() ? nullptr : workDir.c_str(), &si, &pi);
  ::CloseHandle(stdinRead);
  if (logHandle != INVALID_HANDLE_VALUE) ::CloseHandle(logHandle);
  if (!ok) {
    ::CloseHandle(stdinWrite);
    error = "The provider sidecar did not start. See " + wire::pathUtf8(program.logPath) + ".";
    return false;
  }
  ::CloseHandle(pi.hThread);
  out.process = pi.hProcess;
  out.stdinWrite = stdinWrite;
  return true;
#else
  std::array<int, 2> stdinPipe{-1, -1};
  if (::pipe(stdinPipe.data()) != 0) {
    error = "Could not create a stdin pipe for the provider sidecar.";
    return false;
  }
  (void)::fcntl(stdinPipe[1], F_SETFD, FD_CLOEXEC);

  int logFd = ::open(program.logPath.c_str(), O_WRONLY | O_CREAT | O_APPEND, 0600);
  if (logFd < 0) logFd = ::open("/dev/null", O_WRONLY);

  std::vector<std::string> args{
      program.node.string(),
      program.script.string(),
      "--data-dir",
      program.dataDir.string(),
      "--exit-on-stdin-close",
  };
  std::vector<char*> argv;
  argv.reserve(args.size() + 1);
  for (std::string& arg : args) argv.push_back(arg.data());
  argv.push_back(nullptr);

  std::vector<std::pair<std::string, std::string>> overrides{
      {"PORT", std::to_string(port)},
      {"NODETOOL_SIDECAR_TOKEN", token},
      {"NODE_COMPILE_CACHE", compileCache.string()},
  };
  if (!program.daemon.empty()) {
    overrides.emplace_back("NODETOOL_DAEMON_PATH", program.daemon.string());
  }
  std::vector<std::string> envStrings = buildEnv(overrides);
  std::vector<char*> envp;
  envp.reserve(envStrings.size() + 1);
  for (std::string& entry : envStrings) envp.push_back(entry.data());
  envp.push_back(nullptr);

  const std::string workDir = program.script.parent_path().string();
  const pid_t pid = ::fork();
  if (pid < 0) {
    (void)::close(stdinPipe[0]);
    (void)::close(stdinPipe[1]);
    if (logFd >= 0) (void)::close(logFd);
    error = "Could not fork the provider sidecar.";
    return false;
  }
  if (pid == 0) {
    (void)::dup2(stdinPipe[0], STDIN_FILENO);
    if (logFd >= 0) {
      (void)::dup2(logFd, STDOUT_FILENO);
      (void)::dup2(logFd, STDERR_FILENO);
      (void)::close(logFd);
    }
    (void)::close(stdinPipe[0]);
    (void)::close(stdinPipe[1]);
    if (!workDir.empty()) (void)::chdir(workDir.c_str());
    ::execve(program.node.c_str(), argv.data(), envp.data());
    ::_exit(127);
  }
  (void)::close(stdinPipe[0]);
  if (logFd >= 0) (void)::close(logFd);
  out.pid = pid;
  out.stdinWrite = stdinPipe[1];
  return true;
#endif
}

bool checkHealth(nodetool::net::Client& client, const std::string& baseUrl, std::stop_token stop) {
  nodetool::net::Request req;
  req.method = "GET";
  req.url = baseUrl + "/health";
  req.maxRedirects = 0;
  req.connectTimeout = kHealthTimeout;
  req.timeout = kHealthTimeout;

  std::mutex mu;
  std::condition_variable cv;
  bool done = false;
  bool healthy = false;
  (void)client.send(std::move(req), stop)
      .forward([&](nodetool::Result<nodetool::net::Response> resp) {
        std::lock_guard lock(mu);
        healthy = resp && resp.value().head.status == 200;
        done = true;
        cv.notify_one();
      });
  std::unique_lock lock(mu);
  cv.wait(lock, [&] { return done; });
  return healthy;
}

}  // namespace

// Thread-safe: `mutex` serializes start, lookup, and shutdown.
// Ownership: shared by SidecarSupervisor and (weakly) by resolver callbacks.
struct SidecarSupervisor::State {
  explicit State(SidecarSupervisorOptions opts) : options(std::move(opts)) {}
  ~State() { shutdown(); }
  State(const State&) = delete;
  State& operator=(const State&) = delete;
  State(State&&) = delete;
  State& operator=(State&&) = delete;

  void shutdown() {
    std::lock_guard lock(mutex);
    stopped = true;
    stopProcess(process);
    endpoint.reset();
  }

  bool ensureEndpoint(std::stop_token stop, SidecarEndpoint& out, std::string& error) {
    std::lock_guard lock(mutex);
    if (stopped) {
      error = "The provider sidecar supervisor was shut down.";
      return false;
    }
    if (!options.endpointUrl.empty()) {
      out = {options.endpointUrl, options.token};
      return true;
    }
    if (endpoint) {
      if (const auto exited = pollExited(process, logPath)) {
        endpoint.reset();
      } else {
        out = *endpoint;
        return true;
      }
    }
    const ResolvedProgram program = resolveProgram(options);
    if (!program.error.empty()) {
      error = program.error;
      return false;
    }
    logPath = program.logPath;
    const int port = freeLoopbackPort();
    if (port <= 0) {
      error = "Could not allocate a loopback port for the provider sidecar.";
      return false;
    }
    const std::string token = randomToken();
    if (token.empty()) {
      error = "Could not generate a bearer token for the provider sidecar.";
      return false;
    }
    if (!spawnSidecar(program, port, token, process, error)) return false;

    const std::string baseUrl = "http://127.0.0.1:" + std::to_string(port);
    nodetool::net::ClientOptions healthOpts;
    healthOpts.maxConcurrent = 1;
    healthOpts.useSystemProxy = false;
    healthOpts.egress = nodetool::net::EgressPolicy::loopbackOnly({"/health"});
    nodetool::net::Client healthClient(std::move(healthOpts));

    const auto deadline = Clock::now() + kStartTimeout;
    while (Clock::now() < deadline) {
      if (stop.stop_requested()) {
        stopProcess(process);
        error = "Cancelled while starting the provider sidecar.";
        return false;
      }
      if (const auto exited = pollExited(process, logPath)) {
        error = *exited;
        return false;
      }
      if (checkHealth(healthClient, baseUrl, stop)) {
        endpoint = SidecarEndpoint{baseUrl, token};
        out = *endpoint;
        return true;
      }
      std::this_thread::sleep_for(kHealthPollInterval);
    }
    stopProcess(process);
    error = "The provider sidecar did not become ready in time. See " + wire::pathUtf8(logPath) + ".";
    return false;
  }

  const SidecarSupervisorOptions options;
  std::mutex mutex;
  bool stopped = false;                      // guarded by mutex
  ChildProcess process;                      // guarded by mutex
  fs::path logPath;                          // guarded by mutex
  std::optional<SidecarEndpoint> endpoint;   // guarded by mutex
};

SidecarSupervisor::SidecarSupervisor(SidecarSupervisorOptions options)
    : state_(std::make_shared<State>(std::move(options))) {}

SidecarSupervisor::~SidecarSupervisor() { shutdown(); }

void SidecarSupervisor::shutdown() {
  if (state_) state_->shutdown();
}

SidecarEndpointResolver SidecarSupervisor::resolver() const {
  return [weak = std::weak_ptr<State>(state_)](
             std::stop_token stop,
             std::function<void(bool, SidecarEndpoint, std::string)> done) {
    const auto self = weak.lock();
    if (!self) {
      done(false, {}, "The provider sidecar supervisor is gone.");
      return;
    }
    SidecarEndpoint endpoint;
    std::string error;
    const bool ok = self->ensureEndpoint(stop, endpoint, error);
    done(ok, std::move(endpoint), std::move(error));
  };
}

}  // namespace gr::cli
