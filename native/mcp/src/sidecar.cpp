#include "nodetool/mcp/sidecar.h"

#include "nodetool/core/lane.h"
#include "nodetool/daemon/transport.h"
#include "nodetool/daemon/wire/paths.h"
#include "nodetool/net/client.h"
#include "nodetool/net/egress.h"

#include <algorithm>
#include <array>
#include <atomic>
#include <cctype>
#include <cerrno>
#include <chrono>
#include <condition_variable>
#include <cstddef>
#include <cstdint>
#include <cstring>
#include <fstream>
#include <mutex>
#include <optional>
#include <span>
#include <stdexcept>
#include <stop_token>
#include <thread>
#include <utility>
#include <variant>
#include <vector>

#if defined(_WIN32)
#ifndef NOMINMAX
#define NOMINMAX
#endif
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>
#include <bcrypt.h>
#else
#include <arpa/inet.h>
#include <fcntl.h>
#include <netinet/in.h>
#include <signal.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <unistd.h>
#if defined(__APPLE__)
#include <cstdlib>
#endif
extern char** environ;
#endif

namespace nodetool::mcp {
namespace fs = std::filesystem;
namespace transport = daemon::transport;
namespace wire = daemon::wire;
using Clock = std::chrono::steady_clock;

namespace {

constexpr std::array<std::string_view, 5> kProviderTools{
    "find_model", "list_providers", "list_models", "generate_text", "transcribe_audio",
};
constexpr std::array<const char*, 3> kRoutingArgs{"project", "timeline_id", "workflow_id"};
constexpr std::string_view kProtocolVersion = "2025-06-18";
constexpr std::string_view kMcpPath = "/mcp";
constexpr std::string_view kHealthPath = "/health";
constexpr int kMaxListPages = 20;
constexpr std::size_t kMaxQuotedBody = 300;
constexpr std::uint64_t kMaxMcpAnswerBytes = std::uint64_t{16} << 20U;
constexpr auto kStartTimeout = std::chrono::seconds(30);
constexpr auto kStopTimeout = std::chrono::seconds(4);
constexpr auto kHealthTimeout = std::chrono::seconds(2);
constexpr auto kHealthPollInterval = std::chrono::milliseconds(150);
constexpr auto kMcpTimeout = std::chrono::seconds(600);
constexpr auto kMcpConnectTimeout = std::chrono::seconds(5);
constexpr unsigned kWorkerThreads = 4;

#if defined(_WIN32)
constexpr std::string_view kNodeName = "node.exe";
constexpr std::string_view kFfmpegName = "ffmpeg.exe";
#else
constexpr std::string_view kNodeName = "node";
constexpr std::string_view kFfmpegName = "ffmpeg";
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
    // Both Contents/MacOS and Contents/Helpers sit beside Contents/Resources.
    return selfDir.parent_path() / "Resources" / "backend";
#elif defined(_WIN32)
    return selfDir / "backend";
#else
    for (const char* app : {"nodetool-timeline", "nodetool-node-editor"}) {
        const fs::path share = selfDir.parent_path() / "share" / app / "backend";
        std::error_code ec;
        if (fs::exists(share, ec)) return share;
    }
    return selfDir / "backend";
#endif
}

// Resolved paths for launching a sidecar child process. Value.
struct ResolvedProgram {
    fs::path node;
    fs::path script;
    fs::path daemon;
    fs::path ffmpeg;
    fs::path dataDir;
    fs::path logPath;
    std::string error;
};

ResolvedProgram resolveProgram(const SidecarConfig& config) {
    ResolvedProgram out;
    const fs::path self = transport::selfExecutable();
    const fs::path selfDir = self.empty() ? fs::path() : self.parent_path();
    const fs::path backend = backendFolder(selfDir);

    out.dataDir = config.dataDir.empty() ? defaultDataDir() : config.dataDir;
    if (out.dataDir.empty() || !out.dataDir.is_absolute()) {
        out.error = "Could not resolve an absolute NodeTool data folder for the provider sidecar.";
        return out;
    }
    out.logPath = config.logPath.empty() ? (out.dataDir / "logs" / "mcp-relay-sidecar.log") : config.logPath;

    const std::string envScript = wire::envUtf8("NT_SIDECAR_SCRIPT");
    if (!config.sidecarScript.empty()) {
        out.script = config.sidecarScript;
    } else if (!envScript.empty()) {
        out.script = wire::pathFromUtf8(envScript);
    } else if (!backend.empty() && isRegularFile(backend / "sidecar.mjs")) {
        out.script = backend / "sidecar.mjs";
    } else if (!selfDir.empty()) {
        // Development build checkout: native/timeline/build/nodetool-mcp-relay -> packages/sidecar/dist/sidecar.mjs
        const fs::path devScript = (selfDir / ".." / ".." / ".." / "packages" / "sidecar" / "dist" / "sidecar.mjs").lexically_normal();
        out.script = isRegularFile(devScript) ? devScript : (backend.empty() ? devScript : backend / "sidecar.mjs");
    }

    const fs::path bundledNode = backend.empty() ? fs::path() : (backend / "runtime" / wire::pathFromUtf8(kNodeName));
    const fs::path adjacentNode = selfDir.empty() ? fs::path() : (selfDir / wire::pathFromUtf8(kNodeName));
    if (!config.nodeBinary.empty()) {
        if (!config.nodeBinary.is_absolute()) {
            out.error = "Configured Node runtime path for the provider sidecar must be an absolute path.";
            return out;
        }
        out.node = config.nodeBinary;
    } else if (const std::string envNode = trimAscii(wire::envUtf8("NODETOOL_NODE")); !envNode.empty()) {
        const fs::path candidate = wire::pathFromUtf8(envNode);
        if (!candidate.is_absolute()) {
            out.error = "NODETOOL_NODE must be an absolute path to a Node executable.";
            return out;
        }
        if (!isExecutableFile(candidate)) {
            out.error = "NODETOOL_NODE does not point to an executable Node runtime. Run `nodetool mcp install` again.";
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

    if (!config.daemonBinary.empty()) {
        out.daemon = config.daemonBinary;
    } else if (const std::string envDaemon = wire::envUtf8("NODETOOL_DAEMON_PATH"); !envDaemon.empty()) {
        out.daemon = wire::pathFromUtf8(envDaemon);
    } else if (!selfDir.empty()) {
        const fs::path name = wire::pathFromUtf8(transport::kDaemonExecutableName);
        for (const fs::path& candidate : {selfDir / name, selfDir.parent_path() / "Helpers" / name}) {
            if (isExecutableFile(candidate)) {
                out.daemon = candidate;
                break;
            }
        }
    }

    if (wire::envUtf8("NODETOOL_FFMPEG_PATH").empty() && !selfDir.empty()) {
        const fs::path name = wire::pathFromUtf8(kFfmpegName);
        for (const fs::path& candidate : {
                 selfDir / name,
                 selfDir.parent_path() / "Helpers" / name,
                 (selfDir / ".." / "build-ffmpeg-lgpl" / "install" / "bin" / name).lexically_normal(),
             }) {
            if (isExecutableFile(candidate)) {
                out.ffmpeg = candidate;
                break;
            }
        }
    }

    if (!isRegularFile(out.script)) {
        out.error = "No provider sidecar script was found (" + wire::pathUtf8(out.script) +
                    "). Set NT_SIDECAR_SCRIPT to packages/sidecar/dist/sidecar.mjs in a development run.";
        return out;
    }
    if (!isExecutableFile(out.node)) {
        out.error =
            "No Node runtime was found for the provider sidecar. Set NODETOOL_NODE to an absolute path "
            "(or set NODETOOL_ALLOW_PATH_NODE=1 in a development run).";
        return out;
    }
    if (!isExecutableFile(out.daemon)) {
        out.error = "No nodetool-daemon binary was found for the provider sidecar. Set NODETOOL_DAEMON_PATH in a development run.";
        return out;
    }
    return out;
}

// 32 random bytes encoded as 64 lowercase hex characters.
Result<std::string> randomToken() {
    std::array<std::uint8_t, 32> bytes{};
#if defined(_WIN32)
    if (::BCryptGenRandom(nullptr, bytes.data(), static_cast<ULONG>(bytes.size()), BCRYPT_USE_SYSTEM_PREFERRED_RNG) != 0) {
        return Error{Errc::Internal, "Could not generate a sidecar bearer token.", {}};
    }
#elif defined(__APPLE__)
    ::arc4random_buf(bytes.data(), bytes.size());
#else
    std::ifstream random("/dev/urandom", std::ios::binary);
    random.read(reinterpret_cast<char*>(bytes.data()), static_cast<std::streamsize>(bytes.size()));
    if (!random || random.gcount() != static_cast<std::streamsize>(bytes.size())) {
        return Error{Errc::Internal, "Could not read /dev/urandom for a sidecar bearer token.", {}};
    }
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

Result<int> freeLoopbackPort() {
#if defined(_WIN32)
    WSADATA wsa{};
    if (::WSAStartup(MAKEWORD(2, 2), &wsa) != 0) {
        return Error{Errc::Internal, "WSAStartup failed.", {}};
    }
    const SOCKET sock = ::socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
    if (sock == INVALID_SOCKET) return Error{Errc::Internal, "Could not allocate a loopback port.", {}};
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
#else
    const int sock = ::socket(AF_INET, SOCK_STREAM, 0);
    if (sock < 0) return Error{Errc::Internal, "Could not allocate a loopback port.", {}};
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
#endif
    if (port <= 0) return Error{Errc::Internal, "No free loopback port for the provider sidecar.", {}};
    return port;
}

// Child process handle. Guarded by SidecarTools::State::Shared::mutex while
// active; ownership transfers to ProcessReaper when retired.
struct SidecarProcess {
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

// Checks whether a running child process has already exited without blocking.
std::optional<std::string> pollExited(SidecarProcess& proc, const fs::path& logPath) {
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
        return "The provider sidecar exited with code " + std::to_string(WEXITSTATUS(status)) + ". See " + wire::pathUtf8(logPath) + ".";
    }
    return "The provider sidecar stopped. See " + wire::pathUtf8(logPath) + ".";
#endif
}

// Begins a graceful stop (closes stdin pipe and sends SIGTERM on POSIX) without waiting.
// Returns true once the process has already exited (or was not running).
bool initiateStopProcess(SidecarProcess& proc) noexcept {
#if defined(_WIN32)
    if (proc.stdinWrite != nullptr) {
        ::CloseHandle(proc.stdinWrite);
        proc.stdinWrite = nullptr;
    }
    if (proc.process == nullptr) return true;
    if (::WaitForSingleObject(proc.process, 0) == WAIT_OBJECT_0) {
        ::CloseHandle(proc.process);
        proc.process = nullptr;
        return true;
    }
    return false;
#else
    if (proc.stdinWrite >= 0) {
        (void)::close(proc.stdinWrite);
        proc.stdinWrite = -1;
    }
    if (proc.pid <= 0) return true;
    int status = 0;
    if (::waitpid(proc.pid, &status, WNOHANG) > 0) {
        proc.pid = -1;
        return true;
    }
    (void)::kill(proc.pid, SIGTERM);
    return false;
#endif
}

// Non-blocking reap check. Returns true once the process is gone and cleaned up.
bool pollReaped(SidecarProcess& proc) noexcept {
#if defined(_WIN32)
    if (proc.process == nullptr) return true;
    if (::WaitForSingleObject(proc.process, 0) != WAIT_OBJECT_0) return false;
    ::CloseHandle(proc.process);
    proc.process = nullptr;
    return true;
#else
    if (proc.pid <= 0) return true;
    int status = 0;
    const pid_t got = ::waitpid(proc.pid, &status, WNOHANG);
    if (got > 0 || (got < 0 && errno == ECHILD)) {
        proc.pid = -1;
        return true;
    }
    return false;
#endif
}

// Force-kills and reaps a process whose graceful stop deadline elapsed.
void forceKillProcess(SidecarProcess& proc) noexcept {
#if defined(_WIN32)
    if (proc.stdinWrite != nullptr) {
        ::CloseHandle(proc.stdinWrite);
        proc.stdinWrite = nullptr;
    }
    if (proc.process != nullptr) {
        (void)::TerminateProcess(proc.process, 1);
        (void)::WaitForSingleObject(proc.process, 1000);
        ::CloseHandle(proc.process);
        proc.process = nullptr;
    }
#else
    if (proc.stdinWrite >= 0) {
        (void)::close(proc.stdinWrite);
        proc.stdinWrite = -1;
    }
    if (proc.pid <= 0) return;
    const pid_t pid = std::exchange(proc.pid, -1);
    int status = 0;
    if (::waitpid(pid, &status, WNOHANG) > 0) return;
    (void)::kill(pid, SIGKILL);
    while (::waitpid(pid, &status, 0) < 0 && errno == EINTR) {}
#endif
}

void stopProcess(SidecarProcess& proc) {
    if (initiateStopProcess(proc)) return;
    const auto deadline = Clock::now() + kStopTimeout;
    while (Clock::now() < deadline) {
        if (pollReaped(proc)) return;
        std::this_thread::sleep_for(std::chrono::milliseconds(20));
    }
    forceKillProcess(proc);
}

// Reaps retired child sidecars off the caller thread so dropEndpoint() never
// holds Shared::mutex or stalls workers across the 4-second SIGTERM wait.
// Thread-safe: `State::mutex` guards `retiring`, `stop` and lazy creation of
// `m_thread`. If starting the reaper thread or queuing fails, `retire()` keeps
// ownership locally and stops/reaps the child synchronously without throwing.
// `stop()` and `~ProcessReaper()` join `m_thread` and synchronously drain any
// remaining unassigned entries in `retiring`.
class ProcessReaper {
public:
    using ThreadFactory = std::function<std::thread(std::function<void()>)>;

    explicit ProcessReaper(ThreadFactory factory = {})
        : m_state(std::make_shared<State>()), m_threadFactory(std::move(factory)) {}

    ~ProcessReaper() { stop(); }
    ProcessReaper(const ProcessReaper&) = delete;
    ProcessReaper& operator=(const ProcessReaper&) = delete;

    void retire(SidecarProcess proc) noexcept {
        if (!proc.running()) return;
        if (initiateStopProcess(proc)) return;
        const auto deadline = Clock::now() + kStopTimeout;
        bool stopDirect = false;
        try {
            {
                const std::lock_guard lock(m_state->mutex);
                if (m_state->stop) {
                    stopDirect = true;
                } else {
                    m_state->retiring.reserve(m_state->retiring.size() + 1);
                    if (!m_thread.joinable()) {
                        // Owned by ProcessReaper; stop() and ~ProcessReaper() join before destruction.
                        m_thread = startThread();
                    }
                    m_state->retiring.push_back(RetiringProcess{proc, deadline});
                }
            }
        } catch (...) {
            stopDirect = true;
        }
        if (stopDirect) {
            finishOneSync(proc, deadline);
            return;
        }
        m_state->cv.notify_one();
    }

    void stop() noexcept {
        std::thread thread;
        std::vector<RetiringProcess> leftovers;
        try {
            {
                const std::lock_guard lock(m_state->mutex);
                m_state->stop = true;
                thread = std::move(m_thread);
                if (!thread.joinable()) {
                    leftovers.swap(m_state->retiring);
                }
            }
            m_state->cv.notify_all();
        } catch (...) {  // NOLINT(bugprone-empty-catch): stop/destructor must not throw
        }
        if (thread.joinable()) {
            try {
                thread.join();
            } catch (...) {  // NOLINT(bugprone-empty-catch): join failed; drain remaining entries below
            }
        }
        try {
            const std::lock_guard lock(m_state->mutex);
            if (!m_state->retiring.empty()) {
                if (leftovers.empty()) {
                    leftovers.swap(m_state->retiring);
                } else {
                    try {
                        leftovers.insert(leftovers.end(), m_state->retiring.begin(), m_state->retiring.end());
                        m_state->retiring.clear();
                    } catch (...) {
                        for (auto& item : m_state->retiring) forceKillProcess(item.proc);
                        m_state->retiring.clear();
                    }
                }
            }
        } catch (...) {  // NOLINT(bugprone-empty-catch): stop/destructor must not throw
        }
        if (!leftovers.empty()) finishRetiringSync(leftovers);
    }

private:
    // One retired sidecar process and its SIGKILL deadline. Value.
    struct RetiringProcess {
        SidecarProcess proc;
        Clock::time_point deadline;
    };

    // Thread-safe: `mutex` guards `retiring` and `stop`. Shared between
    // ProcessReaper and its joined reaper thread so the worker lambda never
    // captures raw `this` (rule 12).
    struct State {
        std::mutex mutex;
        std::condition_variable cv;
        std::vector<RetiringProcess> retiring;
        bool stop = false;
    };

    static void finishOneSync(SidecarProcess& proc, Clock::time_point deadline) noexcept {
        try {
            while (Clock::now() < deadline) {
                if (pollReaped(proc)) return;
                std::this_thread::sleep_for(std::chrono::milliseconds(20));
            }
        } catch (...) {  // NOLINT(bugprone-empty-catch): fallback must force-kill child
        }
        forceKillProcess(proc);
    }

    static void finishRetiringSync(std::vector<RetiringProcess>& active) noexcept {
        try {
            while (!active.empty()) {
                const auto now = Clock::now();
                std::erase_if(active, [now](RetiringProcess& item) {
                    if (pollReaped(item.proc)) return true;
                    if (now >= item.deadline) {
                        forceKillProcess(item.proc);
                        return true;
                    }
                    return false;
                });
                if (!active.empty()) std::this_thread::sleep_for(std::chrono::milliseconds(20));
            }
        } catch (...) {  // NOLINT(bugprone-empty-catch): fallback must force-kill remaining children
            for (auto& item : active) forceKillProcess(item.proc);
            active.clear();
        }
    }

    std::thread startThread() {
        std::shared_ptr<State> state = m_state;
        auto entry = [state = std::move(state)] { run(state); };
        if (m_threadFactory) {
            std::thread started = m_threadFactory(std::move(entry));
            if (!started.joinable()) throw std::runtime_error("reaper thread factory returned non-joinable thread");
            return started;
        }
        return std::thread(std::move(entry));
    }

    static void run(const std::shared_ptr<State>& state) noexcept {
        std::vector<RetiringProcess> active;
        try {
            while (true) {
                {
                    std::unique_lock lock(state->mutex);
                    if (active.empty()) {
                        state->cv.wait(lock, [&state] { return state->stop || !state->retiring.empty(); });
                    }
                    if (!state->retiring.empty()) {
                        active.reserve(active.size() + state->retiring.size());
                        for (const auto& item : state->retiring) active.push_back(item);
                        state->retiring.clear();
                    }
                    if (active.empty() && state->stop) return;
                }
                const auto now = Clock::now();
                std::erase_if(active, [now](RetiringProcess& item) {
                    if (pollReaped(item.proc)) return true;
                    if (now >= item.deadline) {
                        forceKillProcess(item.proc);
                        return true;
                    }
                    return false;
                });
                if (!active.empty()) {
                    std::unique_lock lock(state->mutex);
                    state->cv.wait_for(lock, std::chrono::milliseconds(20), [&state] { return !state->retiring.empty(); });
                }
            }
        } catch (...) {  // NOLINT(bugprone-empty-catch): worker thread must not terminate; reap active children
            finishRetiringSync(active);
        }
    }

    // Shared with the joined reaper thread so its lambda captures no raw `this` (rule 12).
    std::shared_ptr<State> m_state;
    ThreadFactory m_threadFactory;
    std::thread m_thread;
};

#if !defined(_WIN32)
// Builds a child environment by replacing or appending `overrides` onto the
// current `environ` without mutating the parent process environment.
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

Result<SidecarProcess> spawnSidecar(const ResolvedProgram& program, int port, const std::string& token) {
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
        return Error{Errc::Internal, "Could not create a stdin pipe for the provider sidecar.", {}};
    }
    ::SetHandleInformation(stdinWrite, HANDLE_FLAG_INHERIT, 0);

    HANDLE logHandle = ::CreateFileW(program.logPath.c_str(), FILE_APPEND_DATA, FILE_SHARE_READ | FILE_SHARE_WRITE, &sa,
                                     OPEN_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr);
    if (logHandle == INVALID_HANDLE_VALUE) {
        logHandle = ::CreateFileW(L"NUL", GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE, &sa, OPEN_EXISTING, 0, nullptr);
    }

    auto quote = [](const std::wstring& s) {
        std::wstring q;
        q.reserve(s.size() + 2);
        q.push_back(L'"');
        std::size_t backslashes = 0;
        for (wchar_t c : s) {
            if (c == L'\\') {
                ++backslashes;
            } else if (c == L'"') {
                q.append(backslashes * 2 + 1, L'\\');
                q.push_back(L'"');
                backslashes = 0;
            } else {
                if (backslashes > 0) {
                    q.append(backslashes, L'\\');
                    backslashes = 0;
                }
                q.push_back(c);
            }
        }
        if (backslashes > 0) q.append(backslashes * 2, L'\\');
        q.push_back(L'"');
        return q;
    };
    std::wstring cmd = quote(program.node.wstring()) + L" " + quote(program.script.wstring()) + L" --data-dir " +
                       quote(program.dataDir.wstring()) + L" --exit-on-stdin-close";

    // Build wide environment block inheriting parent env + sidecar vars.
    std::vector<std::pair<std::wstring, std::wstring>> overrides{
        {L"PORT", std::to_wstring(port)},
        {L"NODETOOL_SIDECAR_TOKEN", std::wstring(token.begin(), token.end())},
        {L"NODETOOL_DAEMON_PATH", program.daemon.wstring()},
        {L"NODE_COMPILE_CACHE", compileCache.wstring()},
    };
    if (!program.ffmpeg.empty()) {
        overrides.emplace_back(L"NODETOOL_FFMPEG_PATH", program.ffmpeg.wstring());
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
        return Error{Errc::SidecarFailed, "The provider sidecar did not start.", wire::pathUtf8(program.logPath)};
    }
    ::CloseHandle(pi.hThread);
    SidecarProcess out;
    out.process = pi.hProcess;
    out.stdinWrite = stdinWrite;
    return out;
#else
    std::array<int, 2> stdinPipe{-1, -1};
    if (::pipe(stdinPipe.data()) != 0) {
        return Error{Errc::Internal, "Could not create a stdin pipe for the provider sidecar.", {}};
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
    for (auto& arg : args) argv.push_back(arg.data());
    argv.push_back(nullptr);

    std::vector<std::pair<std::string, std::string>> envOverrides{
        {"PORT", std::to_string(port)},
        {"NODETOOL_SIDECAR_TOKEN", token},
        {"NODETOOL_DAEMON_PATH", program.daemon.string()},
        {"NODE_COMPILE_CACHE", compileCache.string()},
    };
    if (!program.ffmpeg.empty()) {
        envOverrides.emplace_back("NODETOOL_FFMPEG_PATH", program.ffmpeg.string());
    }
    std::vector<std::string> envStrings = buildEnv(envOverrides);
    std::vector<char*> envp;
    envp.reserve(envStrings.size() + 1);
    for (auto& entry : envStrings) envp.push_back(entry.data());
    envp.push_back(nullptr);

    const std::string workDir = program.script.parent_path().string();
    long maxFd = ::sysconf(_SC_OPEN_MAX);
    if (maxFd < 0 || maxFd > 65536) maxFd = 65536;

    const pid_t pid = ::fork();
    if (pid < 0) {
        (void)::close(stdinPipe[0]);
        (void)::close(stdinPipe[1]);
        if (logFd >= 0) (void)::close(logFd);
        return Error{Errc::SidecarFailed, "fork failed while starting the provider sidecar.", wire::pathUtf8(program.logPath)};
    }
    if (pid == 0) {
        (void)::dup2(stdinPipe[0], STDIN_FILENO);
        if (logFd >= 0) {
            (void)::dup2(logFd, STDOUT_FILENO);
            (void)::dup2(logFd, STDERR_FILENO);
        }
        for (int fd = 3; fd < maxFd; ++fd) (void)::close(fd);
        if (!workDir.empty()) (void)::chdir(workDir.c_str());
        ::execve(argv[0], argv.data(), envp.data());
        ::_exit(127);
    }
    (void)::close(stdinPipe[0]);
    if (logFd >= 0) (void)::close(logFd);
    SidecarProcess out;
    out.pid = pid;
    out.stdinWrite = stdinPipe[1];
    return out;
#endif
}

std::string headerValue(const std::vector<net::Header>& headers, std::string_view name) {
    const auto same = [name](const net::Header& header) {
        return std::ranges::equal(header.name, name, [](char a, char b) {
            return std::tolower(static_cast<unsigned char>(a)) == std::tolower(static_cast<unsigned char>(b));
        });
    };
    const auto found = std::ranges::find_if(headers, same);
    return found == headers.end() ? std::string() : found->value;
}

std::optional<RpcError> rpcErrorOf(const Json& message) {
    const auto error = message.find("error");
    if (error == message.end()) return std::nullopt;
    RpcError out;
    if (error->is_object()) {
        if (const auto code = error->find("code"); code != error->end() && code->is_number_integer()) out.code = code->get<int>();
        if (const auto text = error->find("message"); text != error->end() && text->is_string()) out.message = text->get<std::string>();
    }
    if (out.message.empty()) out.message = "The sidecar answered an error without a message.";
    return out;
}

std::variant<Json, std::string> parseMcpResponse(const net::Response& response, std::uint64_t id) {
    const auto view = response.body.view();
    // NOLINTNEXTLINE(cppcoreguidelines-pro-type-reinterpret-cast): UTF-8 response body
    const std::string body(reinterpret_cast<const char*>(view.data()), view.size());
    const std::string contentType = headerValue(response.head.headers, "content-type");
    std::vector<std::string> messages;
    if (contentType.starts_with("text/event-stream")) {
        std::size_t start = 0;
        while (start < body.size()) {
            std::size_t end = body.find('\n', start);
            if (end == std::string::npos) end = body.size();
            std::string_view line(body.data() + start, end - start);
            if (line.ends_with('\r')) line.remove_suffix(1);
            if (line.starts_with("data:")) messages.emplace_back(line.substr(5));
            start = end + 1;
        }
    } else {
        messages.push_back(body);
    }
    for (const auto& text : messages) {
        Json message = Json::parse(text, nullptr, false);
        if (message.is_object() && message.contains("id") && message["id"] == Json(id)) return message;
    }
    if (response.head.status < 200 || response.head.status >= 300) {
        std::string why = "the provider sidecar answered HTTP " + std::to_string(response.head.status);
        const Json parsed = Json::parse(body, nullptr, false);
        if (const auto error = parsed.is_object() ? rpcErrorOf(parsed) : std::nullopt) return why + ": " + error->message;
        if (!body.empty()) why += ": " + body.substr(0, kMaxQuotedBody);
        return why;
    }
    return std::string("the provider sidecar answer holds no response to the request");
}

Json mergeTools(Json base, const Json& liveProviders) {
    if (!base.is_array()) base = Json::array();
    if (!liveProviders.is_array() || liveProviders.empty()) return base;
    for (const auto& providerTool : liveProviders) {
        if (!providerTool.is_object()) continue;
        const std::string name = providerTool.value("name", std::string());
        if (!isSidecarProviderTool(name)) continue;
        bool replaced = false;
        for (auto& existing : base) {
            if (existing.is_object() && existing.value("name", std::string()) == name) {
                existing = providerTool;
                replaced = true;
                break;
            }
        }
        if (!replaced) base.push_back(providerTool);
    }
    return base;
}

}  // namespace

bool isSidecarProviderTool(std::string_view name) noexcept {
    return std::ranges::find(kProviderTools, name) != kProviderTools.end();
}

fs::path defaultDataDir() {
    if (const std::string env = wire::envUtf8("NODETOOL_DATA_DIR"); !env.empty()) {
        return wire::pathFromUtf8(env);
    }
#if defined(_WIN32)
    if (const std::string appData = wire::envUtf8("APPDATA"); !appData.empty()) {
        return wire::pathFromUtf8(appData) / "nodetool";
    }
    if (const std::string home = wire::envUtf8("USERPROFILE"); !home.empty()) {
        return wire::pathFromUtf8(home) / "AppData" / "Roaming" / "nodetool";
    }
    return {};
#else
    if (const std::string xdg = wire::envUtf8("XDG_DATA_HOME"); !xdg.empty()) {
        const fs::path candidate = wire::pathFromUtf8(xdg);
        if (candidate.is_absolute()) return candidate / "nodetool";
    }
    if (const std::string home = wire::envUtf8("HOME"); !home.empty()) {
        return wire::pathFromUtf8(home) / ".local" / "share" / "nodetool";
    }
    return {};
#endif
}

// Relay thread creates and destroys SidecarTools::State; worker tasks run on
// `lane` and share `shared`.
struct SidecarTools::State {
    // Thread-safe: `mutex` guards `stopping`, `starting`, `generation`,
    // `process`, `baseUrl`, `token` and `activeLogPath`; `nextId` is atomic;
    // `fallback`, `config` and `unavailable` are immutable after construction;
    // `reaper` and `http` are internally synchronized.
    // Shared between SidecarTools::State and in-flight Lane tasks so that a
    // timed-out Lane::shutdown() cannot free this state while a worker still runs.
    // Owns no Lane, so the last shared_ptr may safely drop on a Lane worker thread.
    struct Shared {
        Shared(CachedTools fallbackIn, SidecarConfig configIn, std::string unavailableIn)
            : fallback(std::move(fallbackIn)),
              config(std::move(configIn)),
              unavailable(std::move(unavailableIn)),
              reaper(config.reaperThreadFactory),
              http(makeHttpClient()) {}

        ~Shared() {
            try {
                beginStop();
                http.shutdown(Clock::now() + std::chrono::seconds(2));
                stopActiveAndReaper();
            } catch (...) {  // NOLINT(bugprone-empty-catch): destructor must not throw
            }
        }

        Shared(const Shared&) = delete;
        Shared& operator=(const Shared&) = delete;

        void beginStop() {
        {
            const std::lock_guard lock(mutex);
            stopping = true;
        }
        stopSource.request_stop();
        readyCv.notify_all();
    }

    void retireActive() {
        SidecarProcess old;
        {
            const std::lock_guard lock(mutex);
            old = std::exchange(process, {});
            baseUrl.clear();
            token.clear();
            ++generation;
        }
        reaper.retire(old);
    }

    void stopActiveAndReaper() {
        retireActive();
        reaper.stop();
    }

    static net::Client makeHttpClient() {
        net::ClientOptions options;
        options.maxConcurrent = 8;
        options.useSystemProxy = false;
        options.egress = net::EgressPolicy::loopbackOnly({std::string(kHealthPath), std::string(kMcpPath)});
        return net::Client(std::move(options));
    }

    // Resolved sidecar HTTP endpoint snapshot. Value.
    struct Endpoint {
        std::string baseUrl;
        std::string token;
        bool external = false;
        std::uint64_t generation = 0;
    };

    // Worker thread only. Returns the ready sidecar endpoint, starting the
    // sidecar process once if needed. Concurrent callers share one launch.
    Result<Endpoint> ensureReady(std::stop_token stop) {
        if (!config.endpointUrl.empty()) {
            return Endpoint{config.endpointUrl, config.token, true, 0};
        }
        std::unique_lock lock(mutex);
        while (true) {
            if (stopping || stop.stop_requested()) return Error{Errc::Cancelled, "The relay is closing.", {}};
            if (starting) {
                readyCv.wait(lock, [&] { return !starting || stopping || stop.stop_requested(); });
                continue;
            }
            if (process.running() && !baseUrl.empty()) {
                if (pollExited(process, activeLogPath).has_value()) {
                    baseUrl.clear();
                    token.clear();
                    ++generation;
                } else {
                    return Endpoint{baseUrl, token, false, generation};
                }
            }
            starting = true;
            lock.unlock();
            auto launched = launchAndWait(stop);
            lock.lock();
            starting = false;
            if (!launched) {
                readyCv.notify_all();
                return launched.error();
            }
            if (stopping) {
                SidecarProcess aborted = std::exchange(launched.value().process, {});
                lock.unlock();
                readyCv.notify_all();
                reaper.retire(aborted);
                return Error{Errc::Cancelled, "The relay is closing.", {}};
            }
            process = std::exchange(launched.value().process, {});
            baseUrl = std::move(launched.value().baseUrl);
            token = std::move(launched.value().token);
            activeLogPath = std::move(launched.value().logPath);
            ++generation;
            Endpoint out{baseUrl, token, false, generation};
            readyCv.notify_all();
            return out;
        }
    }

    // Worker thread only. Drops a sidecar that stopped answering so the next
    // ensureReady() spawns a fresh one. Never holds `mutex` across stopProcess.
    void dropEndpoint(const std::string& failedUrl, std::uint64_t failedGeneration) {
        SidecarProcess old;
        {
            const std::lock_guard lock(mutex);
            if (generation != failedGeneration || baseUrl != failedUrl) return;
            old = std::exchange(process, {});
            baseUrl.clear();
            token.clear();
            ++generation;
        }
        reaper.retire(old);
    }

    // Newly launched sidecar child and connection details. Value.
    struct Launched {
        SidecarProcess process;
        std::string baseUrl;
        std::string token;
        fs::path logPath;
    };

    // Worker thread only. Waits for one buffered HTTP response using Op::forward
    // so it runs cleanly on Lane threads without hitting Op::wait's Worker-only check.
    Result<net::Response> sendSync(net::Request req, std::stop_token stop) {
        // Thread-safe: `mutex` guards `result` and `cv`. Shared between this
        // waiter and the libcurl completion callback.
        struct Sync {
            std::mutex mutex;
            std::condition_variable_any cv;
            std::optional<Result<net::Response>> result;
        };
        // Shared between this waiter and the libcurl completion callback.
        auto sync = std::make_shared<Sync>();
        auto weakTask = http.send(std::move(req), stop).forward([sync](Result<net::Response> answer) {
            {
                const std::lock_guard lock(sync->mutex);
                sync->result = std::move(answer);
            }
            sync->cv.notify_one();
        });
        std::unique_lock lock(sync->mutex);
        (void)sync->cv.wait(lock, stop, [&] { return sync->result.has_value(); });
        if (sync->result.has_value()) return std::move(*sync->result);
        if (const auto task = weakTask.lock()) task->cancel(true);
        return Error{Errc::Cancelled, "The request was cancelled.", {}};
    }

    // Worker thread only, called without `mutex` held.
    Result<Launched> launchAndWait(std::stop_token stop) {
        const ResolvedProgram program = resolveProgram(config);
        if (!program.error.empty()) {
            return Error{Errc::SidecarFailed, program.error, wire::pathUtf8(program.logPath)};
        }
        const auto port = freeLoopbackPort();
        if (!port) return port.error();
        const auto secret = randomToken();
        if (!secret) return secret.error();
        auto spawned = spawnSidecar(program, port.value(), secret.value());
        if (!spawned) return spawned.error();

        SidecarProcess proc = std::move(spawned).value();
        const std::string url = "http://127.0.0.1:" + std::to_string(port.value());
        const auto deadline = Clock::now() + kStartTimeout;
        while (Clock::now() < deadline) {
            if (stop.stop_requested() || isStopping()) {
                stopProcess(proc);
                return Error{Errc::Cancelled, "The relay is closing.", {}};
            }
            if (const auto died = pollExited(proc, program.logPath)) {
                return Error{Errc::SidecarFailed, *died, wire::pathUtf8(program.logPath)};
            }
            net::Request req;
            req.method = "GET";
            req.url = url + std::string(kHealthPath);
            req.maxRedirects = 0;
            req.connectTimeout = kHealthTimeout;
            req.timeout = kHealthTimeout;
            auto health = sendSync(std::move(req), stop);
            if (health && health.value().head.status == 200) {
                return Launched{std::move(proc), url, secret.value(), program.logPath};
            }
            const auto sleepUntil = std::min(Clock::now() + kHealthPollInterval, deadline);
            while (Clock::now() < sleepUntil) {
                if (stop.stop_requested() || isStopping()) {
                    stopProcess(proc);
                    return Error{Errc::Cancelled, "The relay is closing.", {}};
                }
                std::this_thread::sleep_for(std::chrono::milliseconds(20));
            }
        }
        stopProcess(proc);
        return Error{Errc::SidecarFailed,
                     "The provider sidecar did not become ready in time. See " + wire::pathUtf8(program.logPath) + ".",
                     wire::pathUtf8(program.logPath)};
    }

    bool isStopping() {
        const std::lock_guard lock(mutex);
        return stopping;
    }

    // Worker thread only. Sends one JSON-RPC message to /mcp, restarting a dead
    // child sidecar at most once.
    std::variant<Json, std::string> postMcp(const std::string& method, const Json& params, std::stop_token stop) {
        for (int attempt = 0; attempt < 2; ++attempt) {
            auto endpoint = ensureReady(stop);
            if (!endpoint) return endpoint.error().message;
            const std::uint64_t id = nextId.fetch_add(1, std::memory_order_relaxed);
            const std::string payload = dumpJson(Json{{"jsonrpc", "2.0"}, {"id", id}, {"method", method}, {"params", params}});
            net::Request req;
            req.method = "POST";
            req.url = net::resolveRedirectUrl(endpoint.value().baseUrl, std::string(kMcpPath));
            if (!endpoint.value().token.empty()) req.headers.push_back({"Authorization", "Bearer " + endpoint.value().token});
            req.headers.push_back({"Content-Type", "application/json"});
            req.headers.push_back({"Accept", "application/json, text/event-stream"});
            req.headers.push_back({"MCP-Protocol-Version", std::string(kProtocolVersion)});
            // NOLINTNEXTLINE(cppcoreguidelines-pro-type-reinterpret-cast): UTF-8 request body
            const auto* bytes = reinterpret_cast<const std::byte*>(payload.data());
            req.body = Bytes(std::vector<std::byte>(bytes, bytes + payload.size()));
            req.priority = Priority::Interactive;
            req.maxRedirects = 0;
            req.connectTimeout = kMcpConnectTimeout;
            req.timeout = kMcpTimeout;
            req.maxResponseBytes = kMaxMcpAnswerBytes;
            auto response = sendSync(std::move(req), stop);
            if (!response) {
                if (attempt == 0 && !endpoint.value().external && !stop.stop_requested() && !isStopping()) {
                    dropEndpoint(endpoint.value().baseUrl, endpoint.value().generation);
                    continue;
                }
                return response.error().message;
            }
            if (response.value().head.status == 401) {
                return std::string("The provider sidecar refused the bearer token.");
            }
            return parseMcpResponse(response.value(), id);
        }
        return std::string("The provider sidecar did not answer.");
    }

    // Worker thread only. Fetches the five provider tools from the sidecar.
    Json fetchProviderTools(std::stop_token stop) {
        Json found = Json::array();
        std::optional<std::string> cursor;
        for (int page = 0; page < kMaxListPages; ++page) {
            Json params = Json::object();
            if (cursor) params["cursor"] = *cursor;
            const auto reply = postMcp("tools/list", params, stop);
            const auto* message = std::get_if<Json>(&reply);
            if (message == nullptr || rpcErrorOf(*message)) return Json::array();
            const auto result = message->find("result");
            if (result == message->end() || !result->is_object()) return Json::array();
            const auto tools = result->find("tools");
            if (tools == result->end() || !tools->is_array()) return Json::array();
            for (const auto& tool : *tools) {
                if (tool.is_object() && isSidecarProviderTool(tool.value("name", std::string()))) {
                    found.push_back(tool);
                }
            }
            const auto next = result->find("nextCursor");
            if (next == result->end() || !next->is_string() || next->get_ref<const std::string&>().empty()) break;
            cursor = next->get<std::string>();
        }
        return found;
    }

    CachedTools fallback;
    SidecarConfig config;
    std::string unavailable;
    std::stop_source stopSource;
    std::atomic<std::uint64_t> nextId{1};

    std::mutex mutex;
    std::condition_variable readyCv;
    bool stopping = false;
    bool starting = false;
    std::uint64_t generation = 0;
    SidecarProcess process;
    std::string baseUrl;
    std::string token;
    fs::path activeLogPath;

    // Stops retired sidecar children off Shared::mutex and joins in stopActiveAndReaper().
    ProcessReaper reaper;

        // Destroyed after ~Shared shuts it down explicitly.
        net::Client http;
    };

    State(CachedTools fallbackIn, SidecarConfig configIn, std::string unavailableIn)
        : shared(std::make_shared<Shared>(std::move(fallbackIn), std::move(configIn), std::move(unavailableIn))),
          lane(kWorkerThreads) {}

    ~State() {
        try {
            shared->beginStop();
            lane.stop();
            shared->http.shutdown(Clock::now() + std::chrono::seconds(2));
            // Retire the active sidecar immediately and unconditionally drain after
            // lane.shutdown(), even if the lane timed out.
            shared->retireActive();
            (void)lane.shutdown(Clock::now() + kStopTimeout);
            shared->stopActiveAndReaper();
        } catch (...) {  // NOLINT(bugprone-empty-catch): destructor must not throw
        }
    }

    State(const State&) = delete;
    State& operator=(const State&) = delete;

    // Shared with in-flight Lane tasks so a timed-out Lane::shutdown() cannot free
    // Shared while a worker thread still references it.
    std::shared_ptr<Shared> shared;
    Lane lane;
};

SidecarTools::SidecarTools(CachedTools fallback, SidecarConfig config, std::string unavailable)
    : m_state(std::make_unique<State>(std::move(fallback), std::move(config), std::move(unavailable))) {}

SidecarTools::~SidecarTools() = default;

void SidecarTools::listTools(ToolsDone done) {
    struct ListJob {
        Json base = Json::array();
        ToolsDone done;
    };
    // Shared with the Lane job so the relay thread can fall back cleanly if post() fails.
    auto job = std::make_shared<ListJob>();
    job->done = std::move(done);
    m_state->shared->fallback.listTools([&job](std::variant<Json, RpcError> outcome) {
        if (auto* tools = std::get_if<Json>(&outcome)) job->base = std::move(*tools);
    });
    if (!m_state->shared->unavailable.empty()) {
        job->done(std::move(job->base));
        return;
    }
    const auto posted = m_state->lane.post(Priority::Interactive, [shared = m_state->shared, job](std::stop_token laneStop) {
        const auto live = shared->fetchProviderTools(laneStop);
        job->done(mergeTools(std::move(job->base), live));
    });
    if (!posted) job->done(std::move(job->base));
}

void SidecarTools::callTool(const std::string& name, Json arguments, CallDone done) {
    if (!isSidecarProviderTool(name)) {
        m_state->shared->fallback.callTool(name, std::move(arguments), std::move(done));
        return;
    }
    if (!m_state->shared->unavailable.empty()) {
        done(errorResult(m_state->shared->unavailable));
        return;
    }
    if (arguments.is_object()) {
        for (const char* key : kRoutingArgs) arguments.erase(key);
    }
    struct CallJob {
        std::string name;
        Json arguments;
        CallDone done;
    };
    // Shared with the Lane job so post() failure still answers and the lambda captures no std::string.
    auto job = std::make_shared<CallJob>(CallJob{name, std::move(arguments), std::move(done)});
    const auto posted = m_state->lane.post(Priority::Interactive, [shared = m_state->shared, job](std::stop_token laneStop) {
        const auto reply = shared->postMcp("tools/call", Json{{"name", job->name}, {"arguments", std::move(job->arguments)}}, laneStop);
        if (const auto* why = std::get_if<std::string>(&reply)) {
            job->done(errorResult(*why));
            return;
        }
        const Json& message = std::get<Json>(reply);
        if (const auto error = rpcErrorOf(message)) {
            job->done(*error);
            return;
        }
        const auto result = message.find("result");
        if (result == message.end() || !result->is_object()) {
            job->done(RpcError{rpc::kInternalError, "The provider sidecar sent no tool result."});
            return;
        }
        job->done(*result);
    });
    if (!posted) job->done(errorResult("The relay is closing."));
}

Json SidecarTools::resources() const { return m_state->shared->fallback.resources(); }

Json SidecarTools::readResource(const std::string& uri) const { return m_state->shared->fallback.readResource(uri); }

}  // namespace nodetool::mcp
