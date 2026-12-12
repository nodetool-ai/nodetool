#include "scheduler_service.h"

#include "nodetool/daemon/transport.h"

#include <algorithm>
#include <array>
#include <charconv>
#include <cmath>
#include <condition_variable>
#include <cstdio>
#include <cstdlib>
#include <deque>
#include <fstream>
#include <mutex>
#include <set>
#include <sstream>
#include <thread>
#include <unordered_map>
#include <unordered_set>
#include <utility>
#include <vector>

#if defined(__APPLE__)
#include <mach-o/dyld.h>
#endif

#if !defined(_WIN32)
#include <cerrno>
#include <csignal>
#include <fcntl.h>
#include <poll.h>
#include <sys/wait.h>
#include <unistd.h>
#else
#ifndef NOMINMAX
#define NOMINMAX
#endif
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>
#endif

namespace nodetool::daemon::scheduler {

namespace {

namespace fs = std::filesystem;
using Json = nlohmann::json;
using wire::ErrorCode;

constexpr std::size_t kCatchUpSnapshotCap = 10000;
constexpr int kDispatchBatchSize = 100;

fs::path currentExecutableDir() {
#if defined(__APPLE__)
    std::uint32_t size = 0;
    (void)_NSGetExecutablePath(nullptr, &size);
    if (size > 0) {
        std::string buf(size, '\0');
        if (_NSGetExecutablePath(buf.data(), &size) == 0) {
            std::error_code ec;
            return fs::weakly_canonical(fs::path(buf.c_str()), ec).parent_path();
        }
    }
#elif defined(__linux__)
    std::error_code ec;
    const fs::path exe = fs::read_symlink("/proc/self/exe", ec);
    if (!ec) return exe.parent_path();
#elif defined(_WIN32)
    std::wstring buf(32768, L'\0');
    const DWORD len = GetModuleFileNameW(nullptr, buf.data(), static_cast<DWORD>(buf.size()));
    if (len > 0 && len < buf.size()) {
        buf.resize(len);
        return fs::path(buf).parent_path();
    }
#endif
    return {};
}

bool isExecutableFile(const fs::path& path) {
    if (path.empty()) return false;
    std::error_code ec;
    if (!fs::is_regular_file(path, ec) || ec) return false;
#if !defined(_WIN32)
    return ::access(path.c_str(), X_OK) == 0;
#else
    return true;
#endif
}

fs::path discoverGuestBundle(const fs::path& runnerPath) {
    // NOLINTNEXTLINE(concurrency-mt-unsafe): read-only env lookup
    if (const char* env = std::getenv("NODETOOL_GUEST_BUNDLE"); env != nullptr && env[0] != '\0') {
        const fs::path p = wire::pathFromUtf8(env);
        std::error_code ec;
        if (!fs::is_regular_file(p, ec) || ec) return {};
        const fs::path resolved = fs::weakly_canonical(p, ec);
        return ec ? p : resolved;
    }
    const fs::path runnerDir = runnerPath.parent_path();
    const std::array<fs::path, 12> candidates{
        runnerDir / "guest.bin",
        runnerDir / "guest.js",
        runnerDir / "modules" / "guest.bin",
        runnerDir / "modules" / "guest.js",
        runnerDir / "../Resources/guest.bin",
        runnerDir / "../Resources/guest.js",
        runnerDir / "../graph-runner/guest.bin",
        runnerDir / "../graph-runner/guest.js",
        runnerDir / "../../graph-runner/build/guest.bin",
        runnerDir / "../../graph-runner/build/guest.js",
        runnerDir / "../../../graph-runner/build/guest.bin",
        runnerDir / "../../../graph-runner/build/guest.js",
    };
    for (const auto& candidate : candidates) {
        std::error_code ec;
        if (!candidate.empty() && fs::is_regular_file(candidate, ec) && !ec) {
            const fs::path resolved = fs::weakly_canonical(candidate, ec);
            return ec ? candidate : resolved;
        }
    }
    return {};
}

bool matchesGlobImpl(std::string_view pat, std::string_view str) {
    std::size_t pi = 0;
    std::size_t si = 0;
    std::size_t starPat = std::string_view::npos;
    std::size_t starStr = 0;
    bool starCrossSlash = false;

    while (si < str.size()) {
        if (pi + 1 < pat.size() && pat[pi] == '*' && pat[pi + 1] == '*') {
            while (pi < pat.size() && pat[pi] == '*') ++pi;
            if (pi < pat.size() && pat[pi] == '/') ++pi;
            starPat = pi;
            starStr = si;
            starCrossSlash = true;
            continue;
        }
        if (pi < pat.size() && pat[pi] == '*') {
            ++pi;
            starPat = pi;
            starStr = si;
            starCrossSlash = false;
            continue;
        }
        if (pi < pat.size() && (pat[pi] == str[si] || (pat[pi] == '?' && str[si] != '/'))) {
            ++pi;
            ++si;
            continue;
        }
        if (starPat != std::string_view::npos) {
            if (!starCrossSlash && str[starStr] == '/') return false;
            ++starStr;
            si = starStr;
            pi = starPat;
            continue;
        }
        return false;
    }

    while (pi < pat.size() && pat[pi] == '*') ++pi;
    return pi == pat.size();
}

bool matchesAnyPattern(const std::vector<std::string>& patterns, const std::string& relPath, const std::string& baseName) {
    for (const auto& pattern : patterns) {
        if (pattern.empty()) continue;
        if (pattern == "*" || pattern == "**" || pattern == "**/*") return true;
        if (pattern.find('/') != std::string::npos) {
            if (matchesGlobImpl(pattern, relPath)) return true;
        } else {
            if (matchesGlobImpl(pattern, baseName) || matchesGlobImpl(pattern, relPath)) return true;
        }
    }
    return false;
}

std::string stringOf(const Json& obj, const char* key) {
    if (!obj.is_object()) return {};
    const auto it = obj.find(key);
    return (it != obj.end() && it->is_string()) ? it->get<std::string>() : std::string();
}

std::string readConfigString(const Json& config, const char* key, const std::string& fallback) {
    if (!config.is_object()) return fallback;
    const auto it = config.find(key);
    return (it != config.end() && it->is_string()) ? it->get<std::string>() : fallback;
}

bool readConfigBool(const Json& config, const char* key, bool fallback) {
    if (!config.is_object()) return fallback;
    const auto it = config.find(key);
    if (it == config.end() || it->is_null()) return fallback;
    if (it->is_boolean()) return it->get<bool>();
    if (it->is_number_integer()) return it->get<std::int64_t>() != 0;
    return fallback;
}

double readConfigDouble(const Json& config, const char* key, double fallback) {
    if (!config.is_object()) return fallback;
    const auto it = config.find(key);
    if (it == config.end() || it->is_null()) return fallback;
    if (it->is_number()) return it->get<double>();
    return fallback;
}

std::vector<std::string> readConfigStringArray(const Json& config, const char* key, std::vector<std::string> fallback) {
    if (!config.is_object()) return fallback;
    const auto it = config.find(key);
    if (it == config.end() || !it->is_array()) return fallback;
    std::vector<std::string> out;
    for (const auto& item : *it) {
        if (item.is_string()) out.push_back(item.get<std::string>());
    }
    return out;
}

std::string readConcurrencyPolicy(const Json& config) {
    const std::string raw = readConfigString(config, "concurrency", "parallel");
    if (raw == "queue" || raw == "skip" || raw == "parallel") return raw;
    return "parallel";
}

struct ScannedEntry {
    std::int64_t mtimeMs = 0;
    std::uintmax_t size = 0;
    bool isDir = false;
    bool hasSize = true;
};

std::int64_t fileTimeToEpochMs(fs::file_time_type ft) {
    using namespace std::chrono;
    const auto sctp = time_point_cast<milliseconds>(ft - fs::file_time_type::clock::now() + system_clock::now());
    return sctp.time_since_epoch().count();
}

struct ScanResult {
    std::unordered_map<std::string, ScannedEntry> entries;
    bool truncated = false;
    std::optional<std::string> error;
};

ScanResult scanWatchDirectory(const fs::path& watchPath, bool recursive, const std::vector<std::string>& patterns,
                              const std::vector<std::string>& ignorePatterns,
                              std::size_t snapshotCap = kCatchUpSnapshotCap) {
    ScanResult out;
    std::error_code ec;
    if (!fs::exists(watchPath, ec) || ec) {
        out.error = "Watch path does not exist: " + watchPath.string();
        return out;
    }
    if (fs::is_regular_file(watchPath, ec) && !ec) {
        const auto mtime = fs::last_write_time(watchPath, ec);
        const std::int64_t mtimeMs = ec ? 0 : fileTimeToEpochMs(mtime);
        const auto sz = fs::file_size(watchPath, ec);
        const std::string name = watchPath.filename().generic_string();
        if (matchesAnyPattern(patterns, name, name) && !matchesAnyPattern(ignorePatterns, name, name)) {
            out.entries.emplace(watchPath.generic_string(), ScannedEntry{mtimeMs, ec ? 0 : sz, false, true});
        }
        return out;
    }
    if (!fs::is_directory(watchPath, ec) || ec) {
        out.error = "Watch path is neither file nor directory: " + watchPath.string();
        return out;
    }

    const auto visitEntry = [&](const fs::directory_entry& entry) {
        std::error_code entryEc;
        const fs::path absPath = entry.path();
        const fs::path rel = fs::relative(absPath, watchPath, entryEc);
        const std::string relStr = entryEc ? absPath.filename().generic_string() : rel.generic_string();
        const std::string baseName = absPath.filename().generic_string();

        if (!ignorePatterns.empty() && matchesAnyPattern(ignorePatterns, relStr, baseName)) return;
        if (!matchesAnyPattern(patterns, relStr, baseName)) return;

        const bool isDir = entry.is_directory(entryEc);
        if (entryEc) return;
        const auto mtime = entry.last_write_time(entryEc);
        const std::int64_t mtimeMs = entryEc ? 0 : fileTimeToEpochMs(mtime);
        std::uintmax_t sz = 0;
        if (!isDir) {
            sz = entry.file_size(entryEc);
            if (entryEc) sz = 0;
        }
        out.entries.emplace(absPath.generic_string(), ScannedEntry{mtimeMs, sz, isDir, true});
    };

    if (recursive) {
        fs::recursive_directory_iterator it(watchPath, fs::directory_options::skip_permission_denied, ec);
        fs::recursive_directory_iterator end;
        for (; !ec && it != end; it.increment(ec)) {
            if (out.entries.size() >= snapshotCap) {
                out.truncated = true;
                break;
            }
            visitEntry(*it);
        }
    } else {
        fs::directory_iterator it(watchPath, fs::directory_options::skip_permission_denied, ec);
        fs::directory_iterator end;
        for (; !ec && it != end; it.increment(ec)) {
            if (out.entries.size() >= snapshotCap) {
                out.truncated = true;
                break;
            }
            visitEntry(*it);
        }
    }
    return out;
}

std::optional<std::pair<std::int64_t, std::int64_t>> parseSchedulerWorkerId(std::string_view workerId) noexcept {
    constexpr std::string_view kPrefix = "scheduler:";
    if (!workerId.starts_with(kPrefix)) return std::nullopt;
    const std::string_view rest = workerId.substr(kPrefix.size());
    const std::size_t colon = rest.find(':');
    if (colon == std::string_view::npos) return std::nullopt;
    const std::string_view schedPart = rest.substr(0, colon);
    const std::string_view runnerPart = rest.substr(colon + 1);
    if (schedPart.empty() || runnerPart.empty()) return std::nullopt;
    std::int64_t schedPid = 0;
    std::int64_t runnerPid = 0;
    const auto r1 = std::from_chars(schedPart.data(), schedPart.data() + schedPart.size(), schedPid);
    const auto r2 = std::from_chars(runnerPart.data(), runnerPart.data() + runnerPart.size(), runnerPid);
    if (r1.ec != std::errc() || r1.ptr != schedPart.data() + schedPart.size()) return std::nullopt;
    if (r2.ec != std::errc() || r2.ptr != runnerPart.data() + runnerPart.size()) return std::nullopt;
    if (schedPid <= 0 || runnerPid < 0) return std::nullopt;
    return std::make_pair(schedPid, runnerPid);
}

bool isProcessAlive(std::int64_t pid) noexcept {
    if (pid <= 0) return false;
#if !defined(_WIN32)
    if (::kill(static_cast<pid_t>(pid), 0) == 0) return true;
    return errno == EPERM;
#else
    const HANDLE h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, static_cast<DWORD>(pid));
    if (h == nullptr) return false;
    DWORD exitCode = 0;
    const bool alive = (GetExitCodeProcess(h, &exitCode) != 0 && exitCode == STILL_ACTIVE);
    CloseHandle(h);
    return alive;
#endif
}

void terminateOrphanRunner(std::int64_t runnerPid) {
    if (runnerPid <= 0) return;
#if !defined(_WIN32)
    const pid_t pid = static_cast<pid_t>(runnerPid);
    const pid_t pgid = ::getpgid(pid);
    if (pgid != pid) {
        // Runner subprocesses are always placed in their own process group (pgid == pid).
        // Skip signaling if the PID is gone or reused by an unrelated process in another group.
        return;
    }
    (void)::kill(-pgid, SIGTERM);
    const auto deadline = std::chrono::steady_clock::now() + std::chrono::milliseconds(300);
    while (std::chrono::steady_clock::now() < deadline) {
        if (!isProcessAlive(runnerPid)) return;
        std::this_thread::sleep_for(std::chrono::milliseconds(25));
    }
    if (::getpgid(pid) == pid) {
        (void)::kill(-pgid, SIGKILL);
        (void)::kill(pid, SIGKILL);
    }
#else
    const HANDLE h = OpenProcess(PROCESS_TERMINATE | SYNCHRONIZE, FALSE, static_cast<DWORD>(runnerPid));
    if (h == nullptr) return;
    (void)TerminateProcess(h, 1);
    (void)WaitForSingleObject(h, 300);
    CloseHandle(h);
#endif
}

TriggerJobResult parseRunnerOutput(const std::string& stdoutBuf, const std::string& stderrBuf, bool cancelled, bool exitedNormally,
                                   int exitCode, int signalNum) {
    if (cancelled) {
        return TriggerJobResult{"cancelled", std::nullopt};
    }

    std::optional<std::string> terminalStatus;
    std::optional<std::string> terminalError;
    std::istringstream lines(stdoutBuf);
    std::string line;
    while (std::getline(lines, line)) {
        if (!line.empty() && line.back() == '\r') line.pop_back();
        if (line.empty()) continue;
        Json msg = Json::parse(line, nullptr, false);
        if (!msg.is_object()) continue;
        if (msg.value("type", std::string()) == "job_update") {
            const std::string st = msg.value("status", std::string());
            if (st == "completed" || st == "failed" || st == "cancelled") {
                terminalStatus = st;
                if (msg.contains("error") && msg["error"].is_string() && !msg["error"].get<std::string>().empty()) {
                    terminalError = msg["error"].get<std::string>();
                }
            }
        } else if (msg.value("type", std::string()) == "error" && msg.contains("error") && msg["error"].is_string()) {
            terminalError = msg["error"].get<std::string>();
        }
    }

    if (terminalStatus) {
        if (*terminalStatus == "failed" && !terminalError) {
            terminalError = stderrBuf.empty() ? "Workflow run failed" : stderrBuf.substr(0, std::min<std::size_t>(stderrBuf.size(), 512));
        }
        return TriggerJobResult{*terminalStatus, terminalError};
    }

    if (exitedNormally && exitCode == 0) {
        return TriggerJobResult{"completed", std::nullopt};
    }
    std::string errMsg = "nodetool-graph-runner exited abnormally";
    if (exitedNormally) {
        errMsg = "nodetool-graph-runner exited with status " + std::to_string(exitCode);
    } else if (signalNum > 0) {
        errMsg = "nodetool-graph-runner killed by signal " + std::to_string(signalNum);
    }
    if (!stderrBuf.empty()) {
        errMsg += ": " + stderrBuf.substr(0, std::min<std::size_t>(stderrBuf.size(), 512));
    }
    return TriggerJobResult{"failed", std::move(errMsg)};
}

#if defined(_WIN32)
std::wstring utf8ToWide(std::string_view input) {
    if (input.empty()) return {};
    const int needed = MultiByteToWideChar(CP_UTF8, 0, input.data(), static_cast<int>(input.size()), nullptr, 0);
    if (needed <= 0) return {};
    std::wstring out(static_cast<std::size_t>(needed), L'\0');
    (void)MultiByteToWideChar(CP_UTF8, 0, input.data(), static_cast<int>(input.size()), out.data(), needed);
    return out;
}

std::wstring quoteWindowsArg(const std::wstring& arg) {
    if (!arg.empty() && arg.find_first_of(L" \t\n\v\"") == std::wstring::npos) {
        return arg;
    }
    std::wstring out;
    out.push_back(L'"');
    std::size_t backslashes = 0;
    for (wchar_t ch : arg) {
        if (ch == L'\\') {
            ++backslashes;
        } else if (ch == L'"') {
            out.append(backslashes * 2 + 1, L'\\');
            out.push_back(L'"');
            backslashes = 0;
        } else {
            if (backslashes > 0) {
                out.append(backslashes, L'\\');
                backslashes = 0;
            }
            out.push_back(ch);
        }
    }
    if (backslashes > 0) out.append(backslashes * 2, L'\\');
    out.push_back(L'"');
    return out;
}
#endif

struct SpawnedRunner {
    std::int64_t pid = 0;
    fs::path graphFile;
#if !defined(_WIN32)
    int stdoutFd = -1;
    int stderrFd = -1;
    int launchFenceWriteFd = -1;
#else
    HANDLE processHandle = nullptr;
    HANDLE primaryThread = nullptr;
    HANDLE jobObject = nullptr;
    HANDLE stdoutRead = nullptr;
    HANDLE stderrRead = nullptr;
#endif

    SpawnedRunner() = default;
    SpawnedRunner(const SpawnedRunner&) = delete;
    SpawnedRunner& operator=(const SpawnedRunner&) = delete;
    SpawnedRunner(SpawnedRunner&& other) noexcept
        : pid(other.pid),
          graphFile(std::move(other.graphFile)),
#if !defined(_WIN32)
          stdoutFd(other.stdoutFd),
          stderrFd(other.stderrFd),
          launchFenceWriteFd(other.launchFenceWriteFd) {
        other.pid = 0;
        other.stdoutFd = -1;
        other.stderrFd = -1;
        other.launchFenceWriteFd = -1;
    }
#else
          processHandle(other.processHandle),
          primaryThread(other.primaryThread),
          jobObject(other.jobObject),
          stdoutRead(other.stdoutRead),
          stderrRead(other.stderrRead) {
        other.pid = 0;
        other.processHandle = nullptr;
        other.primaryThread = nullptr;
        other.jobObject = nullptr;
        other.stdoutRead = nullptr;
        other.stderrRead = nullptr;
    }
#endif
    SpawnedRunner& operator=(SpawnedRunner&& other) noexcept {
        if (this == &other) return *this;
        close();
        pid = other.pid;
        graphFile = std::move(other.graphFile);
        other.pid = 0;
#if !defined(_WIN32)
        stdoutFd = other.stdoutFd;
        stderrFd = other.stderrFd;
        launchFenceWriteFd = other.launchFenceWriteFd;
        other.stdoutFd = -1;
        other.stderrFd = -1;
        other.launchFenceWriteFd = -1;
#else
        processHandle = other.processHandle;
        primaryThread = other.primaryThread;
        jobObject = other.jobObject;
        stdoutRead = other.stdoutRead;
        stderrRead = other.stderrRead;
        other.processHandle = nullptr;
        other.primaryThread = nullptr;
        other.jobObject = nullptr;
        other.stdoutRead = nullptr;
        other.stderrRead = nullptr;
#endif
        return *this;
    }
    ~SpawnedRunner() { close(); }

    // Unblocks the fenced child so it proceeds to execute nodetool-graph-runner.
    // Must only be called AFTER the job row records this runner's PID and the input is claimed (W2-2, FS-4).
    [[nodiscard]] bool releaseLaunchFence() noexcept {
#if !defined(_WIN32)
        if (launchFenceWriteFd < 0) return false;
        const char go = 'G';
        ssize_t n = 0;
        do {
            n = ::write(launchFenceWriteFd, &go, 1);
        } while (n < 0 && errno == EINTR);
        ::close(launchFenceWriteFd);
        launchFenceWriteFd = -1;
        return n == 1;
#else
        if (primaryThread == nullptr) return false;
        const DWORD prevSuspend = ResumeThread(primaryThread);
        CloseHandle(primaryThread);
        primaryThread = nullptr;
        return prevSuspend != static_cast<DWORD>(-1);
#endif
    }

    // Aborts the fenced child BEFORE it can exec nodetool-graph-runner (W2-2).
    void abortLaunchFence() noexcept {
#if !defined(_WIN32)
        if (launchFenceWriteFd >= 0) {
            ::close(launchFenceWriteFd);
            launchFenceWriteFd = -1;
        }
#else
        if (processHandle != nullptr) {
            (void)TerminateProcess(processHandle, 1);
        }
        if (primaryThread != nullptr) {
            CloseHandle(primaryThread);
            primaryThread = nullptr;
        }
#endif
    }

    void close() noexcept {
#if !defined(_WIN32)
        if (launchFenceWriteFd >= 0) {
            ::close(launchFenceWriteFd);
            launchFenceWriteFd = -1;
        }
        if (stdoutFd >= 0) {
            ::close(stdoutFd);
            stdoutFd = -1;
        }
        if (stderrFd >= 0) {
            ::close(stderrFd);
            stderrFd = -1;
        }
#else
        if (primaryThread != nullptr) {
            CloseHandle(primaryThread);
            primaryThread = nullptr;
        }
        if (stdoutRead != nullptr) {
            CloseHandle(stdoutRead);
            stdoutRead = nullptr;
        }
        if (stderrRead != nullptr) {
            CloseHandle(stderrRead);
            stderrRead = nullptr;
        }
        if (processHandle != nullptr) {
            CloseHandle(processHandle);
            processHandle = nullptr;
        }
        if (jobObject != nullptr) {
            CloseHandle(jobObject);
            jobObject = nullptr;
        }
#endif
        if (!graphFile.empty()) {
            std::error_code removeEc;
            fs::remove(graphFile, removeEc);
            graphFile.clear();
        }
    }
};

struct SpawnRunnerResult {
    std::optional<SpawnedRunner> runner;
    std::optional<std::string> error;
};

SpawnRunnerResult spawnGraphRunnerSubprocess(const TriggerJobSpec& spec) {
    if (spec.graphRunner.empty() || !isExecutableFile(spec.graphRunner)) {
        return {std::nullopt, "nodetool-graph-runner executable not found"};
    }

    const fs::path tmpDir = spec.dataDir.empty() ? fs::temp_directory_path() : (spec.dataDir / "tmp");
    std::error_code ec;
    fs::create_directories(tmpDir, ec);
    const fs::path graphFile = tmpDir / ("trigger-" + spec.jobId + ".json");
    auto removeTempOnFail = [&graphFile]() {
        std::error_code removeEc;
        fs::remove(graphFile, removeEc);
    };

    {
        std::ofstream out(graphFile, std::ios::binary | std::ios::trunc);
        if (!out) {
            removeTempOnFail();
            return {std::nullopt, "failed to write temporary workflow graph file"};
        }
        out << spec.graphJson;
        out.flush();
        if (!out) {
            removeTempOnFail();
            return {std::nullopt, "failed to flush temporary workflow graph file"};
        }
    }

    const std::string paramsStr = spec.params.dump();
    const std::string triggerEventStr = spec.triggerEvent.dump();
    const fs::path guestBundle = discoverGuestBundle(spec.graphRunner);

#if !defined(_WIN32)
    std::vector<std::string> args;
    args.push_back(spec.graphRunner.string());
    args.push_back("run");
    if (!guestBundle.empty()) {
        args.push_back("--bundle");
        args.push_back(guestBundle.string());
    }
    args.push_back("--allow-http");
    args.push_back("--graph");
    args.push_back(graphFile.string());
    args.push_back("--params");
    args.push_back(paramsStr);
    args.push_back("--trigger-event");
    args.push_back(triggerEventStr);
    args.push_back("--job-id");
    args.push_back(spec.jobId);
    args.push_back("--workflow-id");
    args.push_back(spec.workflowId);
    if (!spec.projectId.empty()) {
        args.push_back("--project-id");
        args.push_back(spec.projectId);
    }
    if (!spec.dataDir.empty()) {
        args.push_back("--data-dir");
        args.push_back(spec.dataDir.string());
    }
    if (!spec.userId.empty()) {
        args.push_back("--user");
        args.push_back(spec.userId);
    }

    int stdoutPipe[2]{-1, -1};
    int stderrPipe[2]{-1, -1};
    int fencePipe[2]{-1, -1};
    if (::pipe(stdoutPipe) != 0) {
        removeTempOnFail();
        return {std::nullopt, "failed to create stdout pipe"};
    }
    if (::pipe(stderrPipe) != 0) {
        ::close(stdoutPipe[0]);
        ::close(stdoutPipe[1]);
        removeTempOnFail();
        return {std::nullopt, "failed to create stderr pipe"};
    }
    if (::pipe(fencePipe) != 0) {
        ::close(stdoutPipe[0]);
        ::close(stdoutPipe[1]);
        ::close(stderrPipe[0]);
        ::close(stderrPipe[1]);
        removeTempOnFail();
        return {std::nullopt, "failed to create launch fence pipe"};
    }
    (void)::fcntl(fencePipe[1], F_SETFD, FD_CLOEXEC);

    // Prepare argv and maxFd before fork so the child only calls async-signal-safe functions
    // and never inherits scheduler.lock or daemon client sockets.
    std::vector<char*> argv;
    argv.reserve(args.size() + 1);
    for (auto& arg : args) argv.push_back(arg.data());
    argv.push_back(nullptr);
    const char* runnerExe = argv[0];
    long maxFd = ::sysconf(_SC_OPEN_MAX);
    if (maxFd < 0 || maxFd > 65536) maxFd = 65536;

    const pid_t pid = ::fork();
    if (pid < 0) {
        ::close(stdoutPipe[0]);
        ::close(stdoutPipe[1]);
        ::close(stderrPipe[0]);
        ::close(stderrPipe[1]);
        ::close(fencePipe[0]);
        ::close(fencePipe[1]);
        removeTempOnFail();
        return {std::nullopt, "fork failed while starting nodetool-graph-runner"};
    }

    if (pid == 0) {
        // Place runner in its own process group so cancel and crash recovery can safely terminate it.
        (void)::setpgid(0, 0);
        (void)::dup2(stdoutPipe[1], STDOUT_FILENO);
        (void)::dup2(stderrPipe[1], STDERR_FILENO);
        const int keepFenceRd = fencePipe[0];
        for (int fd = 3; fd < maxFd; ++fd) {
            if (fd != keepFenceRd) (void)::close(fd);
        }
        // W2-2 launch fence: wait for scheduler to persist PID + claim trigger_input before execv.
        // If scheduler dies or aborts before writing 'G', EOF arrives immediately and we exit
        // without ever running nodetool-graph-runner.
        char go = 0;
        ssize_t got = 0;
        do {
            got = ::read(keepFenceRd, &go, 1);
        } while (got < 0 && errno == EINTR);
        ::close(keepFenceRd);
        if (got != 1 || go != 'G') {
            ::_exit(0);
        }
        ::execv(runnerExe, argv.data());
        ::_exit(127);
    }

    (void)::setpgid(pid, pid);
    ::close(stdoutPipe[1]);
    ::close(stderrPipe[1]);
    ::close(fencePipe[0]);
    (void)::fcntl(stdoutPipe[0], F_SETFL, O_NONBLOCK);
    (void)::fcntl(stderrPipe[0], F_SETFL, O_NONBLOCK);

    SpawnedRunner spawned;
    spawned.pid = static_cast<std::int64_t>(pid);
    spawned.graphFile = graphFile;
    spawned.stdoutFd = stdoutPipe[0];
    spawned.stderrFd = stderrPipe[0];
    spawned.launchFenceWriteFd = fencePipe[1];
    return {std::move(spawned), std::nullopt};
#else
    SECURITY_ATTRIBUTES sa{};
    sa.nLength = sizeof(sa);
    sa.bInheritHandle = TRUE;
    HANDLE stdoutRead = nullptr;
    HANDLE stdoutWrite = nullptr;
    HANDLE stderrRead = nullptr;
    HANDLE stderrWrite = nullptr;
    if (CreatePipe(&stdoutRead, &stdoutWrite, &sa, 0) == 0) {
        removeTempOnFail();
        return {std::nullopt, "failed to create stdout pipe"};
    }
    if (CreatePipe(&stderrRead, &stderrWrite, &sa, 0) == 0) {
        CloseHandle(stdoutRead);
        CloseHandle(stdoutWrite);
        removeTempOnFail();
        return {std::nullopt, "failed to create stderr pipe"};
    }
    (void)SetHandleInformation(stdoutRead, HANDLE_FLAG_INHERIT, 0);
    (void)SetHandleInformation(stderrRead, HANDLE_FLAG_INHERIT, 0);

    // W2P2-NEW3: keep filesystem paths as wide strings directly (never ANSI .string() -> UTF-8).
    std::vector<std::wstring> wargs;
    wargs.push_back(spec.graphRunner.wstring());
    wargs.push_back(L"run");
    if (!guestBundle.empty()) {
        wargs.push_back(L"--bundle");
        wargs.push_back(guestBundle.wstring());
    }
    wargs.push_back(L"--allow-http");
    wargs.push_back(L"--graph");
    wargs.push_back(graphFile.wstring());
    wargs.push_back(L"--params");
    wargs.push_back(utf8ToWide(paramsStr));
    wargs.push_back(L"--trigger-event");
    wargs.push_back(utf8ToWide(triggerEventStr));
    wargs.push_back(L"--job-id");
    wargs.push_back(utf8ToWide(spec.jobId));
    wargs.push_back(L"--workflow-id");
    wargs.push_back(utf8ToWide(spec.workflowId));
    if (!spec.projectId.empty()) {
        wargs.push_back(L"--project-id");
        wargs.push_back(utf8ToWide(spec.projectId));
    }
    if (!spec.dataDir.empty()) {
        wargs.push_back(L"--data-dir");
        wargs.push_back(spec.dataDir.wstring());
    }
    if (!spec.userId.empty()) {
        wargs.push_back(L"--user");
        wargs.push_back(utf8ToWide(spec.userId));
    }

    std::wstring cmdLine;
    for (std::size_t i = 0; i < wargs.size(); ++i) {
        if (i > 0) cmdLine.push_back(L' ');
        cmdLine += quoteWindowsArg(wargs[i]);
    }
    const std::wstring exeWide = spec.graphRunner.wstring();

    STARTUPINFOW si{};
    si.cb = sizeof(si);
    si.dwFlags = STARTF_USESTDHANDLES;
    si.hStdInput = INVALID_HANDLE_VALUE;
    si.hStdOutput = stdoutWrite;
    si.hStdError = stderrWrite;
    PROCESS_INFORMATION pi{};

    // W2-2: create suspended and attach to a kill-on-close Job Object so a scheduler crash
    // before PID + input claim are persisted terminates the runner before it runs user code.
    const BOOL ok = CreateProcessW(exeWide.c_str(), cmdLine.data(), nullptr, nullptr, TRUE,
                                   CREATE_NO_WINDOW | CREATE_SUSPENDED, nullptr, nullptr, &si, &pi);
    CloseHandle(stdoutWrite);
    CloseHandle(stderrWrite);
    if (ok == 0) {
        const DWORD err = GetLastError();
        CloseHandle(stdoutRead);
        CloseHandle(stderrRead);
        removeTempOnFail();
        return {std::nullopt, "CreateProcessW failed while starting nodetool-graph-runner (error " + std::to_string(err) + ")"};
    }

    HANDLE jobObj = CreateJobObjectW(nullptr, nullptr);
    bool jobAttached = false;
    if (jobObj != nullptr) {
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION jeli{};
        jeli.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        jobAttached = SetInformationJobObject(jobObj, JobObjectExtendedLimitInformation, &jeli, sizeof(jeli)) != 0 &&
                      AssignProcessToJobObject(jobObj, pi.hProcess) != 0;
    }
    if (!jobAttached) {
        const DWORD err = GetLastError();
        (void)TerminateProcess(pi.hProcess, 1);
        if (jobObj != nullptr) CloseHandle(jobObj);
        CloseHandle(pi.hThread);
        CloseHandle(pi.hProcess);
        CloseHandle(stdoutRead);
        CloseHandle(stderrRead);
        removeTempOnFail();
        return {std::nullopt,
                "failed to attach nodetool-graph-runner to kill-on-close Job Object (error " + std::to_string(err) + ")"};
    }

    SpawnedRunner spawned;
    spawned.pid = static_cast<std::int64_t>(pi.dwProcessId);
    spawned.graphFile = graphFile;
    spawned.processHandle = pi.hProcess;
    spawned.primaryThread = pi.hThread;
    spawned.jobObject = jobObj;
    spawned.stdoutRead = stdoutRead;
    spawned.stderrRead = stderrRead;
    return {std::move(spawned), std::nullopt};
#endif
}

TriggerJobResult waitForSpawnedRunner(SpawnedRunner&& spawned, const std::atomic<bool>& cancelFlag) {
    SpawnedRunner runner = std::move(spawned);
    constexpr std::size_t kMaxOutputBytes = std::size_t{2} * 1024 * 1024;
    constexpr std::size_t kKeepOutputBytes = std::size_t{1024} * 1024;
    std::string stdoutBuf;
    std::string stderrBuf;

#if !defined(_WIN32)
    const pid_t pid = static_cast<pid_t>(runner.pid);
    bool stdoutOpen = runner.stdoutFd >= 0;
    bool stderrOpen = runner.stderrFd >= 0;
    bool termSent = false;
    auto termSentAt = std::chrono::steady_clock::time_point{};
    int waitStatus = 0;
    bool reaped = false;

    const auto drainFd = [](int fd, std::string& dst, bool& openFlag) {
        std::array<char, 4096> chunk{};
        for (;;) {
            const ssize_t n = ::read(fd, chunk.data(), chunk.size());
            if (n > 0) {
                dst.append(chunk.data(), static_cast<std::size_t>(n));
                if (dst.size() > kMaxOutputBytes) {
                    dst.erase(0, dst.size() - kKeepOutputBytes);
                }
            } else if (n == 0) {
                openFlag = false;
                break;
            } else {
                if (errno == EAGAIN || errno == EWOULDBLOCK || errno == EINTR) break;
                openFlag = false;
                break;
            }
        }
    };

    while (stdoutOpen || stderrOpen || !reaped) {
        if (cancelFlag.load(std::memory_order_relaxed)) {
            if (!termSent) {
                if (::kill(-pid, SIGTERM) != 0) (void)::kill(pid, SIGTERM);
                termSent = true;
                termSentAt = std::chrono::steady_clock::now();
            } else if (std::chrono::steady_clock::now() - termSentAt > std::chrono::seconds(2)) {
                if (::kill(-pid, SIGKILL) != 0) (void)::kill(pid, SIGKILL);
            }
        }

        std::array<pollfd, 2> fds{};
        nfds_t nfds = 0;
        if (stdoutOpen) fds[nfds++] = pollfd{runner.stdoutFd, POLLIN, 0};
        if (stderrOpen) fds[nfds++] = pollfd{runner.stderrFd, POLLIN, 0};

        if (nfds > 0) {
            (void)::poll(fds.data(), nfds, 50);
            if (stdoutOpen) drainFd(runner.stdoutFd, stdoutBuf, stdoutOpen);
            if (stderrOpen) drainFd(runner.stderrFd, stderrBuf, stderrOpen);
        } else {
            std::this_thread::sleep_for(std::chrono::milliseconds(20));
        }

        if (!reaped) {
            const pid_t r = ::waitpid(pid, &waitStatus, WNOHANG);
            if (r == pid) {
                reaped = true;
                if (stdoutOpen) drainFd(runner.stdoutFd, stdoutBuf, stdoutOpen);
                if (stderrOpen) drainFd(runner.stderrFd, stderrBuf, stderrOpen);
                stdoutOpen = false;
                stderrOpen = false;
            } else if (r < 0 && errno != EINTR) {
                reaped = true;
                stdoutOpen = false;
                stderrOpen = false;
            }
        }
    }

    runner.close();
    const bool exitedNormally = WIFEXITED(waitStatus);
    const int exitCode = exitedNormally ? WEXITSTATUS(waitStatus) : -1;
    const int sigNum = WIFSIGNALED(waitStatus) ? WTERMSIG(waitStatus) : 0;
    return parseRunnerOutput(stdoutBuf, stderrBuf, cancelFlag.load(std::memory_order_relaxed), exitedNormally, exitCode, sigNum);
#else
    auto drainPipe = [](HANDLE pipe, std::string& dst, bool& openFlag) {
        if (!openFlag || pipe == nullptr) return;
        std::array<char, 4096> chunk{};
        for (;;) {
            DWORD avail = 0;
            if (PeekNamedPipe(pipe, nullptr, 0, nullptr, &avail, nullptr) == 0) {
                openFlag = false;
                break;
            }
            if (avail == 0) break;
            DWORD readBytes = 0;
            const DWORD toRead = std::min<DWORD>(avail, static_cast<DWORD>(chunk.size()));
            if (ReadFile(pipe, chunk.data(), toRead, &readBytes, nullptr) == 0 || readBytes == 0) {
                openFlag = false;
                break;
            }
            dst.append(chunk.data(), static_cast<std::size_t>(readBytes));
            if (dst.size() > kMaxOutputBytes) {
                dst.erase(0, dst.size() - kKeepOutputBytes);
            }
        }
    };

    bool stdoutOpen = runner.stdoutRead != nullptr;
    bool stderrOpen = runner.stderrRead != nullptr;
    bool terminated = false;
    bool exited = false;
    DWORD exitCode = 1;

    while (!exited) {
        if (cancelFlag.load(std::memory_order_relaxed) && !terminated) {
            (void)TerminateProcess(runner.processHandle, 1);
            terminated = true;
        }
        drainPipe(runner.stdoutRead, stdoutBuf, stdoutOpen);
        drainPipe(runner.stderrRead, stderrBuf, stderrOpen);

        const DWORD waitRes = WaitForSingleObject(runner.processHandle, 20);
        if (waitRes == WAIT_OBJECT_0) {
            exited = true;
            drainPipe(runner.stdoutRead, stdoutBuf, stdoutOpen);
            drainPipe(runner.stderrRead, stderrBuf, stderrOpen);
            (void)GetExitCodeProcess(runner.processHandle, &exitCode);
        } else if (waitRes != WAIT_TIMEOUT) {
            exited = true;
            exitCode = 1;
        }
    }

    runner.close();
    return parseRunnerOutput(stdoutBuf, stderrBuf, cancelFlag.load(std::memory_order_relaxed), true, static_cast<int>(exitCode), 0);
#endif
}

} // namespace

struct SchedulerService::Impl : std::enable_shared_from_this<SchedulerService::Impl> {
    Options options;
    SchedulerStore store;

    std::mutex queueMutex;
    std::condition_variable queueCv;
    std::deque<std::function<void()>> tasks;
    bool wakeRequested = false;
    bool stopping = false;

    std::atomic<bool> hasEnabledTriggers{false};
    std::atomic<int> activeJobCount{0};
    std::atomic<bool> lastReportedActive{false};

    struct PendingFileEvent {
        std::string eventType;
        bool isDir = false;
        std::int64_t mtimeMs = 0;
        std::uintmax_t size = 0;
        std::int64_t lastSeenMs = 0;
        bool retryImmediate = false;
        std::string inputId;
    };
    struct WatchedRegistration {
        std::string userId;
        std::string configKey;
        fs::path watchPath;
        bool recursive = false;
        std::vector<std::string> patterns;
        std::vector<std::string> ignorePatterns;
        std::set<std::string> events;
        std::int64_t debounceMs = 0;
        bool catchUp = false;
        std::unordered_map<std::string, ScannedEntry> snapshot;
        std::unordered_map<std::string, PendingFileEvent> pending;
    };
    std::unordered_map<std::string, WatchedRegistration> watches;

    struct RegistrationRunState {
        int running = 0;
    };
    std::unordered_map<std::string, RegistrationRunState> regStates;
    std::unordered_set<std::string> inflightInputs;
    std::unordered_map<std::string, std::function<void(TriggerRpcOutcome)>> queuedFireWaiters;

    struct ActiveJob {
        std::string jobId;
        // Shared with the runner thread so shutdown can cancel or outlive a timed-out runner safely.
        std::shared_ptr<std::atomic<bool>> cancelFlag;
        // Shared with the runner thread so completion never dereferences a raw ActiveJob*.
        std::shared_ptr<std::atomic<bool>> finished = std::make_shared<std::atomic<bool>>(false);
        std::thread thread;
    };
    std::mutex jobsMutex;
    std::condition_variable jobsCv;
    std::vector<std::unique_ptr<ActiveJob>> jobs;

    std::thread workerThread;

    explicit Impl(Options opts) : options(std::move(opts)), store(*options.client) {}

    ~Impl() {
        // Safety net if a timed-out shutdown left a stuck job thread: detach rather than std::terminate().
        // The job thread only holds weak_ptr<Impl> and shared_ptr atomic flags.
        const std::lock_guard lock(jobsMutex);
        for (auto& job : jobs) {
            if (job && job->thread.joinable()) {
                job->thread.detach();
            }
        }
        jobs.clear();
    }

    bool isStopping() {
        const std::lock_guard lock(queueMutex);
        return stopping;
    }

    std::int64_t nowMs() const {
        return options.nowMs ? options.nowMs() : nowEpochMs();
    }

    bool computeActive() const noexcept {
        return hasEnabledTriggers.load(std::memory_order_relaxed) ||
               activeJobCount.load(std::memory_order_relaxed) > 0;
    }

    void notifyActiveChangedIfNeeded() {
        const bool active = computeActive();
        const bool prev = lastReportedActive.exchange(active, std::memory_order_relaxed);
        if (prev != active && options.onActiveChanged) {
            options.onActiveChanged(active);
        }
    }

    void post(std::function<void()> task) {
        {
            const std::lock_guard lock(queueMutex);
            if (stopping) return;
            tasks.push_back(std::move(task));
        }
        queueCv.notify_one();
    }

    struct ScopedStore {
        std::shared_ptr<Client> owned;
        SchedulerStore store;
        explicit ScopedStore(Client& raw) : store(raw) {}
        explicit ScopedStore(std::shared_ptr<Client> client) : owned(std::move(client)), store(*owned) {}
    };

    std::optional<ScopedStore> tryStoreFor(const std::string& userId) {
        if (!options.clientForUser || userId.empty()) {
            return ScopedStore(*options.client);
        }
        auto client = options.clientForUser(userId);
        if (!client) return std::nullopt;
        return ScopedStore(std::move(client));
    }

    ScopedStore requireStoreFor(const std::string& userId) {
        auto scoped = tryStoreFor(userId);
        if (!scoped) {
            throw Refusal(wire::WireError::make(ErrorCode::Internal, "failed to open daemon client for user " + userId));
        }
        return std::move(*scoped);
    }

    bool hasAnyEnabledTriggers() {
        if (options.clientForUser) {
            return !store.listActiveTriggerOwners().empty();
        }
        return store.hasEnabledTriggers();
    }

    std::vector<TriggerRegistrationRow> listAllOwnersEnabled(const std::optional<std::string>& kindFilter = std::nullopt) {
        if (!options.clientForUser) {
            return kindFilter ? store.listEnabledByKind(*kindFilter) : store.listAllEnabled();
        }
        std::vector<TriggerRegistrationRow> out;
        for (const auto& owner : store.listActiveTriggerOwners()) {
            auto scoped = tryStoreFor(owner);
            if (!scoped) continue;
            auto rows = kindFilter ? scoped->store.listEnabledByKind(*kindFilter) : scoped->store.listAllEnabled();
            out.insert(out.end(), std::make_move_iterator(rows.begin()), std::make_move_iterator(rows.end()));
        }
        return out;
    }

    Result<void> reconcileInterruptedJobs() {
        constexpr int kMaxAttempts = 3;
        Error lastErr{Errc::Internal, "failed to reconcile interrupted scheduler jobs", {}};
        for (int attempt = 0; attempt < kMaxAttempts; ++attempt) {
            auto listed = store.listInterruptedSchedulerJobs();
            if (!listed) {
                lastErr = listed.error();
                if (attempt + 1 < kMaxAttempts) {
                    std::this_thread::sleep_for(std::chrono::milliseconds(50));
                }
                continue;
            }
            const auto& interrupted = listed.value();
            if (interrupted.empty()) return {};

            const std::int64_t selfPid = static_cast<std::int64_t>(transport::selfPid());
            const std::string stamp = triggers::isoFromMs(nowMs());
            bool allReconciled = true;
            for (const auto& job : interrupted) {
                const auto parsed = parseSchedulerWorkerId(job.workerId);
                if (!parsed) continue;
                const auto [schedPid, runnerPid] = *parsed;
                if (schedPid == selfPid || isProcessAlive(schedPid)) continue;
                if (runnerPid > 0) {
                    terminateOrphanRunner(runnerPid);
                }
                auto scoped = tryStoreFor(job.userId);
                if (!scoped) {
                    lastErr = Error{Errc::Internal, "failed to open daemon client for user " + job.userId + " during startup reconciliation", {}};
                    allReconciled = false;
                    continue;
                }
                if (!scoped->store.finishJobRow(job.id, "failed", std::string("Interrupted by trigger scheduler restart"), stamp)) {
                    lastErr = Error{Errc::Internal, "failed to mark interrupted job " + job.id + " failed during startup reconciliation", {}};
                    allReconciled = false;
                    continue;
                }
                (void)scoped->store.finalizeInputClaimByJobId(job.id);
            }
            if (allReconciled) return {};
            if (attempt + 1 < kMaxAttempts) {
                std::this_thread::sleep_for(std::chrono::milliseconds(50));
            }
        }
        return lastErr;
    }

    void refreshEnabledFlag() {
        hasEnabledTriggers.store(hasAnyEnabledTriggers(), std::memory_order_relaxed);
        notifyActiveChangedIfNeeded();
    }

    std::vector<std::unique_ptr<ActiveJob>> takeFinishedJobsLocked() {
        std::vector<std::unique_ptr<ActiveJob>> finishedJobs;
        auto it = jobs.begin();
        while (it != jobs.end()) {
            if ((*it)->finished && (*it)->finished->load(std::memory_order_acquire)) {
                finishedJobs.push_back(std::move(*it));
                it = jobs.erase(it);
            } else {
                ++it;
            }
        }
        return finishedJobs;
    }

    static void joinJobs(std::vector<std::unique_ptr<ActiveJob>>& finishedJobs) {
        for (auto& job : finishedJobs) {
            if (job && job->thread.joinable()) job->thread.join();
        }
    }

    void cancelJobProcess(const std::string& jobId) {
        const std::lock_guard lock(jobsMutex);
        for (auto& job : jobs) {
            if (job->jobId == jobId && job->cancelFlag) {
                job->cancelFlag->store(true, std::memory_order_relaxed);
            }
        }
    }

    void persistWatchCursor(const std::string& registrationId, const WatchedRegistration& watched) {
        if (!watched.catchUp) return;
        auto scoped = tryStoreFor(watched.userId);
        if (!scoped) return;
        Json entries = Json::object();
        for (const auto& [path, info] : watched.snapshot) {
            entries[path] = info.mtimeMs;
        }
        Json snapshotJson{{"entries", std::move(entries)}};
        (void)scoped->store.updateRegistrationColumns(registrationId, Json{{"cursor", snapshotJson.dump()}});
    }

    [[nodiscard]] bool deliverFileEvent(SchedulerStore& ownerStore, const TriggerRegistrationRow& reg, const std::string& eventType,
                                        const std::string& filePath, bool isDir, const std::string& inputId, std::int64_t currentMs) {
        const std::string stamp = triggers::isoFromMs(currentMs);
        const Json payload{
            {"event", eventType},
            {"path", filePath},
            {"dest_path", ""},
            {"is_directory", isDir},
            {"timestamp", stamp},
        };
        const auto delivered = ownerStore.deliverTriggerInput(reg.workflowId, reg.nodeId, inputId, payload, currentMs);
        if (delivered.status == DeliverInputStatus::Failed) {
            const std::string err = delivered.error && !delivered.error->empty()
                ? *delivered.error
                : std::string("failed to persist file watch trigger input");
            (void)ownerStore.updateRegistrationColumns(reg.id, Json{{"last_error", err}});
            return false;
        }
        (void)ownerStore.updateRegistrationColumns(reg.id, Json{{"last_fired_at", stamp}, {"last_error", nullptr}});
        return true;
    }

    void runScheduleSweep() {
        const std::int64_t currentMs = nowMs();
        const auto regs = listAllOwnersEnabled(std::string("schedule"));
        for (const auto& reg : regs) {
            auto scoped = tryStoreFor(reg.userId);
            if (!scoped) continue;
            if (const auto wf = scoped->store.loadWorkflow(reg.userId, reg.workflowId)) {
                if (const auto nodeType = findNodeTypeInGraph(wf->graphJson, reg.nodeId)) {
                    if (*nodeType == kEmailTriggerNodeType) continue;
                }
            }

            const auto timing = triggers::computeScheduleTiming(reg.toTimingInput());
            if (!timing) continue;
            if (currentMs < timing->nextFireAtMs) continue;

            const std::int64_t dueAt = timing->nextFireAtMs;
            const std::string stamp = triggers::isoFromMs(currentMs);
            std::string inputId;
            Json payload;
            if (timing->mode == triggers::ScheduleTiming::Mode::Cron) {
                inputId = reg.id + ":cron:" + std::to_string(dueAt);
                payload = Json{
                    {"scheduled_at", triggers::isoFromMs(dueAt)},
                    {"timestamp", stamp},
                    {"source", "schedule"},
                    {"event_type", "tick"},
                };
            } else {
                const std::int64_t tick = dueAt / timing->intervalMs;
                inputId = reg.id + ":" + std::to_string(tick);
                payload = Json{
                    {"tick", tick},
                    {"interval_seconds", timing->intervalSeconds},
                    {"timestamp", stamp},
                    {"source", "schedule"},
                    {"event_type", "tick"},
                };
            }

            const auto delivered = scoped->store.deliverTriggerInput(reg.workflowId, reg.nodeId, inputId, payload, currentMs);
            if (delivered.status == DeliverInputStatus::Failed) {
                const std::string err = delivered.error && !delivered.error->empty()
                    ? *delivered.error
                    : std::string("failed to persist scheduled trigger input");
                (void)scoped->store.updateRegistrationColumns(reg.id, Json{{"last_error", err}});
                continue;
            }
            (void)scoped->store.updateRegistrationColumns(reg.id, Json{{"last_fired_at", stamp}, {"last_error", nullptr}});
        }
    }

    void runFileWatchSweep() {
        const std::int64_t currentMs = nowMs();
        const std::size_t snapshotCap = options.fileWatchSnapshotCap > 0 ? options.fileWatchSnapshotCap : kCatchUpSnapshotCap;
        const std::string truncationError = "File watch snapshot truncated at " + std::to_string(snapshotCap) + " entries";
        const auto regs = listAllOwnersEnabled(std::string("file_watch"));
        std::unordered_set<std::string> activeIds;
        for (const auto& reg : regs) activeIds.insert(reg.id);

        for (auto it = watches.begin(); it != watches.end();) {
            if (activeIds.find(it->first) == activeIds.end()) {
                persistWatchCursor(it->first, it->second);
                it = watches.erase(it);
            } else {
                ++it;
            }
        }

        for (const auto& reg : regs) {
            auto scoped = tryStoreFor(reg.userId);
            if (!scoped) continue;
            auto& ownerStore = scoped->store;

            const std::string rawPath = readConfigString(reg.configJson, "path", ".");
            std::error_code ec;
            fs::path watchPath = fs::absolute(fs::path(rawPath), ec);
            if (ec) watchPath = fs::path(rawPath);
            const bool recursive = readConfigBool(reg.configJson, "recursive", false);
            const std::string cfgKey = watchPath.generic_string() + "|" + (recursive ? "1" : "0");
            const auto patterns = readConfigStringArray(reg.configJson, "patterns", {"*"});
            const auto ignorePatterns = readConfigStringArray(reg.configJson, "ignore_patterns", {});
            const auto eventsVec = readConfigStringArray(reg.configJson, "events", {"created", "modified", "deleted", "moved"});
            const std::set<std::string> eventsSet(eventsVec.begin(), eventsVec.end());
            const double debounceSec = std::max(0.0, readConfigDouble(reg.configJson, "debounce_seconds", 0.0));
            const std::int64_t debounceMs = static_cast<std::int64_t>(std::llround(debounceSec * 1000.0));
            const bool catchUp = readConfigBool(reg.configJson, "catch_up", false);

            auto existingIt = watches.find(reg.id);
            if (existingIt != watches.end() && existingIt->second.configKey != cfgKey) {
                persistWatchCursor(reg.id, existingIt->second);
                watches.erase(existingIt);
                existingIt = watches.end();
            }

            ScanResult scan = scanWatchDirectory(watchPath, recursive, patterns, ignorePatterns, snapshotCap);
            if (scan.error) {
                (void)ownerStore.updateRegistrationColumns(reg.id, Json{{"last_error", *scan.error}});
                continue;
            }

            if (existingIt == watches.end()) {
                WatchedRegistration state;
                state.userId = reg.userId;
                state.configKey = cfgKey;
                state.watchPath = watchPath;
                state.recursive = recursive;
                state.patterns = patterns;
                state.ignorePatterns = ignorePatterns;
                state.events = eventsSet;
                state.debounceMs = debounceMs;
                state.catchUp = catchUp;

                bool anyDeliveryFailed = false;
                bool usedCatchUp = false;
                if (catchUp && reg.cursor && !reg.cursor->empty()) {
                    const Json prevJson = Json::parse(*reg.cursor, nullptr, false);
                    if (prevJson.is_object() && prevJson.contains("entries") && prevJson["entries"].is_object()) {
                        usedCatchUp = true;
                        const auto& prevEntries = prevJson["entries"];
                        for (const auto& [pathStr, cur] : scan.entries) {
                            const auto pit = prevEntries.find(pathStr);
                            if (pit == prevEntries.end() || !pit->is_number()) {
                                if (eventsSet.count("created") > 0) {
                                    const std::string inputId = reg.id + ":catchup:created:" + pathStr + ":" + std::to_string(cur.mtimeMs);
                                    if (deliverFileEvent(ownerStore, reg, "created", pathStr, cur.isDir, inputId, currentMs)) {
                                        state.snapshot[pathStr] = cur;
                                    } else {
                                        anyDeliveryFailed = true;
                                        state.pending[pathStr] = PendingFileEvent{"created", cur.isDir, cur.mtimeMs, cur.size, currentMs, true, inputId};
                                    }
                                } else {
                                    state.snapshot[pathStr] = cur;
                                }
                            } else if (pit->get<std::int64_t>() != cur.mtimeMs && !cur.isDir) {
                                if (eventsSet.count("modified") > 0) {
                                    const std::string inputId = reg.id + ":catchup:modified:" + pathStr + ":" + std::to_string(cur.mtimeMs);
                                    if (deliverFileEvent(ownerStore, reg, "modified", pathStr, cur.isDir, inputId, currentMs)) {
                                        state.snapshot[pathStr] = cur;
                                    } else {
                                        anyDeliveryFailed = true;
                                        state.snapshot[pathStr] = ScannedEntry{pit->get<std::int64_t>(), 0, false, false};
                                        state.pending[pathStr] = PendingFileEvent{"modified", false, cur.mtimeMs, cur.size, currentMs, true, inputId};
                                    }
                                } else {
                                    state.snapshot[pathStr] = cur;
                                }
                            } else {
                                state.snapshot[pathStr] = cur;
                            }
                        }
                        for (const auto& [pathStr, val] : prevEntries.items()) {
                            if (scan.entries.find(pathStr) != scan.entries.end()) continue;
                            const std::int64_t prevMtime = val.is_number() ? val.get<std::int64_t>() : 0;
                            if (scan.truncated) {
                                // FS-6: suppress deletion detection and preserve un-scanned cursor entries on truncated scans.
                                state.snapshot[pathStr] = ScannedEntry{prevMtime, 0, false, false};
                                continue;
                            }
                            if (eventsSet.count("deleted") > 0) {
                                const std::string inputId = reg.id + ":catchup:deleted:" + pathStr + ":" + std::to_string(currentMs);
                                if (!deliverFileEvent(ownerStore, reg, "deleted", pathStr, false, inputId, currentMs)) {
                                    anyDeliveryFailed = true;
                                    state.snapshot[pathStr] = ScannedEntry{prevMtime, 0, false, false};
                                    state.pending[pathStr] = PendingFileEvent{"deleted", false, currentMs, 0, currentMs, true, inputId};
                                }
                            }
                        }
                    }
                }

                if (!usedCatchUp) {
                    state.snapshot = std::move(scan.entries);
                }
                if (scan.truncated) {
                    (void)ownerStore.updateRegistrationColumns(reg.id, Json{{"last_error", truncationError}});
                } else if (!anyDeliveryFailed && reg.lastError &&
                           (reg.lastError->starts_with("Watch path") || reg.lastError->starts_with("File watch snapshot truncated"))) {
                    (void)ownerStore.updateRegistrationColumns(reg.id, Json{{"last_error", nullptr}});
                }
                watches.emplace(reg.id, std::move(state));
                continue;
            }

            auto& state = existingIt->second;
            state.userId = reg.userId;
            state.patterns = patterns;
            state.ignorePatterns = ignorePatterns;
            state.events = eventsSet;
            state.debounceMs = debounceMs;
            state.catchUp = catchUp;

            // FS-7 & FS-8: queue subscribed changes in state.pending and advance state.snapshot ONLY once delivered
            // (unsubscribed events update state.snapshot directly).
            const auto queuePending = [&](const std::string& pathStr, const std::string& eventType, bool isDir,
                                          std::int64_t mtimeMs, std::uintmax_t size) {
                const auto pit = state.pending.find(pathStr);
                if (pit != state.pending.end()) {
                    if (eventType == "deleted" && pit->second.eventType == "deleted") {
                        return;
                    }
                    if (pit->second.eventType == eventType && pit->second.isDir == isDir &&
                        pit->second.mtimeMs == mtimeMs && pit->second.size == size) {
                        return;
                    }
                }
                state.pending[pathStr] = PendingFileEvent{eventType, isDir, mtimeMs, size, currentMs, false, {}};
            };

            for (const auto& [pathStr, cur] : scan.entries) {
                const auto prevIt = state.snapshot.find(pathStr);
                if (prevIt == state.snapshot.end()) {
                    if (state.events.count("created") > 0) {
                        queuePending(pathStr, "created", cur.isDir, cur.mtimeMs, cur.size);
                    } else {
                        state.snapshot[pathStr] = cur;
                    }
                } else if (!cur.isDir &&
                           (prevIt->second.mtimeMs != cur.mtimeMs ||
                            (prevIt->second.hasSize && prevIt->second.size != cur.size))) {
                    if (state.events.count("modified") > 0) {
                        queuePending(pathStr, "modified", false, cur.mtimeMs, cur.size);
                    } else {
                        prevIt->second = cur;
                    }
                } else if (state.pending.find(pathStr) == state.pending.end()) {
                    // Backfill size/dir metadata for unchanged entries (e.g., cursor entries with hasSize=false).
                    prevIt->second = cur;
                }
            }

            if (!scan.truncated) {
                std::vector<std::string> unsubscribedDeleted;
                for (const auto& [pathStr, prev] : state.snapshot) {
                    if (scan.entries.find(pathStr) == scan.entries.end()) {
                        if (state.events.count("deleted") > 0) {
                            queuePending(pathStr, "deleted", prev.isDir, currentMs, 0);
                        } else {
                            unsubscribedDeleted.push_back(pathStr);
                        }
                    }
                }
                for (const auto& pathStr : unsubscribedDeleted) {
                    state.snapshot.erase(pathStr);
                }
            }

            bool anyDeliveryFailed = false;
            for (auto pit = state.pending.begin(); pit != state.pending.end();) {
                if (pit->second.retryImmediate || (currentMs - pit->second.lastSeenMs >= state.debounceMs)) {
                    const std::string inputId = pit->second.inputId.empty()
                        ? (reg.id + ":fw:" + pit->second.eventType + ":" + pit->first + ":" + std::to_string(pit->second.mtimeMs))
                        : pit->second.inputId;
                    if (deliverFileEvent(ownerStore, reg, pit->second.eventType, pit->first, pit->second.isDir, inputId, currentMs)) {
                        if (pit->second.eventType == "deleted") {
                            state.snapshot.erase(pit->first);
                        } else {
                            state.snapshot[pit->first] = ScannedEntry{pit->second.mtimeMs, pit->second.size, pit->second.isDir, true};
                        }
                        pit = state.pending.erase(pit);
                    } else {
                        pit->second.retryImmediate = true;
                        anyDeliveryFailed = true;
                        ++pit;
                    }
                } else {
                    ++pit;
                }
            }

            if (scan.truncated) {
                // FS-6: always record truncation error on steady-state sweeps and preserve state.snapshot.
                (void)ownerStore.updateRegistrationColumns(reg.id, Json{{"last_error", truncationError}});
            } else if (!anyDeliveryFailed && reg.lastError &&
                       (reg.lastError->starts_with("Watch path") || reg.lastError->starts_with("File watch snapshot truncated"))) {
                (void)ownerStore.updateRegistrationColumns(reg.id, Json{{"last_error", nullptr}});
            }
        }
    }

    void recordJobOutcome(SchedulerStore& ownerStore, const std::string& jobId, const std::string& workflowId, const std::string& regId,
                          const std::string& regKind, const std::string& projectId, const std::string& userId,
                          const TriggerJobResult& result, const std::string& stamp) {
        (void)ownerStore.finishJobRow(jobId, result.status, result.error, stamp);

        if (auto reg = ownerStore.getRegistration(regId)) {
            const bool stampFiredAt = (regKind != "schedule" && regKind != "file_watch");
            std::optional<std::string> outcomeError;
            if (result.status != "completed") {
                outcomeError = result.error.value_or(result.status == "cancelled" ? "Workflow run cancelled" : "Workflow run failed");
            }
            const auto disabled = settleTriggerOutcome(*reg, TriggerOutcome{outcomeError, stampFiredAt, stamp});
            Json patch{
                {"last_error", reg->lastError ? Json(*reg->lastError) : Json(nullptr)},
                {"consecutive_failures", reg->consecutiveFailures},
                {"run_count", reg->runCount},
            };
            if (stampFiredAt) patch["last_fired_at"] = reg->lastFiredAt ? Json(*reg->lastFiredAt) : Json(nullptr);
            if (disabled) {
                patch["enabled"] = 0;
                patch["disabled_reason"] = *disabled;
            }
            Json events = Json::array();
            if (disabled || outcomeError) {
                events.push_back(Json{
                    {"kind", "workflow"},
                    {"id", workflowId},
                    {"projectId", answeredProject(userId, projectId)},
                    {"change", "updated"},
                    {"revision", {{"updatedAt", stamp}}},
                });
            }
            (void)ownerStore.updateRegistrationColumns(reg->id, patch, events);
        }
    }

    struct DispatchAttempt {
        std::optional<std::string> jobId;
        bool deferred = false;
        std::optional<wire::WireError> refusal;
    };

    DispatchAttempt dispatchOneInput(const TriggerRegistrationRow& reg, const TriggerInputRow& input) {
        if (isStopping()) {
            return {{}, false, wire::WireError::make(ErrorCode::ShuttingDown, "trigger scheduler is shutting down")};
        }
        if (inflightInputs.count(input.inputId) > 0) return {};

        auto scoped = tryStoreFor(reg.userId);
        if (!scoped) {
            return {{}, false, wire::WireError::make(ErrorCode::Internal, "failed to open daemon client for user " + reg.userId)};
        }
        auto& ownerStore = scoped->store;

        const std::int64_t currentMs = nowMs();
        const std::string stamp = triggers::isoFromMs(currentMs);

        const auto bounds = checkTriggerBounds(reg, currentMs);
        if (!bounds.allowed) {
            const std::string reason = bounds.reason.value_or("disabled");
            (void)ownerStore.updateRegistrationColumns(reg.id, Json{{"enabled", 0}, {"disabled_reason", reason}});
            (void)ownerStore.markInputProcessed(input.id, stamp);
            refreshEnabledFlag();
            return {{}, false, wire::WireError::make(ErrorCode::Validation, "Trigger disabled: " + reason)};
        }

        const std::string policy = readConcurrencyPolicy(reg.configJson);
        auto& rState = regStates[reg.id];
        if (rState.running > 0) {
            if (policy == "skip") {
                (void)ownerStore.markInputProcessed(input.id, stamp);
                return {{}, false, wire::WireError::make(ErrorCode::Conflict, "Trigger skipped while another run is active")};
            }
            if (policy == "queue") {
                return {{}, true, std::nullopt};
            }
        }

        const auto wf = ownerStore.loadWorkflow(reg.userId, reg.workflowId);
        if (!wf) {
            (void)ownerStore.updateRegistrationColumns(reg.id, Json{{"last_error", "Workflow not found"}});
            return {{}, false, wire::WireError::make(ErrorCode::NotFound, "Workflow not found")};
        }

        const std::string jobId = transport::randomHex32();
        const Json params = triggerRunParams(reg, currentMs);
        const Json triggerEvent{
            {"node_id", reg.nodeId},
            {"payload", input.payload},
            {"input_id", input.inputId},
        };

        TriggerJobSpec spec;
        spec.jobId = jobId;
        spec.userId = reg.userId;
        spec.workflowId = wf->id;
        spec.projectId = wf->projectId;
        spec.workflowName = wf->name;
        spec.graphJson = wf->graphJson;
        spec.params = params;
        spec.triggerEvent = triggerEvent;
        spec.dataDir = options.dataDir;
        spec.graphRunner = options.graphRunner;

        const std::int64_t selfPid = static_cast<std::int64_t>(transport::selfPid());
        const std::string initialWorkerId = "scheduler:" + std::to_string(selfPid) + ":0";

        auto cancelFlag = std::make_shared<std::atomic<bool>>(false);
        std::shared_ptr<SpawnedRunner> spawnedRunner;
        JobRunnerFn injectedRunner = options.jobRunner;

        if (!injectedRunner) {
            // Create the job as "scheduled" BEFORE launching the runner and BEFORE marking the
            // trigger_input processed so a crash in this window never silently drops the input.
            if (!ownerStore.createJobRow(jobId, reg.userId, wf->id, wf->projectId, wf->name, wf->graphJson, params, stamp, "scheduled",
                                         initialWorkerId)) {
                const std::string err = "failed to create job row";
                (void)ownerStore.updateRegistrationColumns(reg.id, Json{{"last_error", err}});
                return {{}, false, wire::WireError::make(ErrorCode::Internal, err)};
            }

            SpawnRunnerResult spawned = spawnGraphRunnerSubprocess(spec);
            if (!spawned.runner) {
                (void)ownerStore.markInputProcessed(input.id, stamp);
                const TriggerJobResult failRes{"failed", spawned.error.value_or("failed to start nodetool-graph-runner")};
                recordJobOutcome(ownerStore, jobId, wf->id, reg.id, reg.kind, wf->projectId, reg.userId, failRes, stamp);
                refreshEnabledFlag();
                return DispatchAttempt{jobId, false, std::nullopt};
            }

            const std::string runningWorkerId =
                "scheduler:" + std::to_string(selfPid) + ":" + std::to_string(spawned.runner->pid);
            if (options.onBeforeCommitLaunchForTest) {
                options.onBeforeCommitLaunchForTest(spawned.runner->pid);
            }
            // W2-2, F1, FS-3 & FS-4: persist runner PID, claim trigger_input BEFORE releasing the launch
            // fence, verify releaseLaunchFence() succeeds, and release the claim if fence release fails.
            const bool markedRunning = ownerStore.markJobRunning(jobId, runningWorkerId, stamp);
            if (!markedRunning) {
                spawned.runner->abortLaunchFence();
                const std::atomic<bool> cancelNow{true};
                (void)waitForSpawnedRunner(std::move(*spawned.runner), cancelNow);
                (void)ownerStore.finishJobRow(jobId, "failed", std::string("failed to mark job running"), stamp);
                return {{}, false, wire::WireError::make(ErrorCode::Internal, "failed to mark job running")};
            }
            if (options.onBeforeReleaseFenceForTest) {
                options.onBeforeReleaseFenceForTest(spawned.runner->pid);
            }
            if (!ownerStore.claimInputForLaunch(input.id, jobId, stamp)) {
                spawned.runner->abortLaunchFence();
                const std::atomic<bool> cancelNow{true};
                (void)waitForSpawnedRunner(std::move(*spawned.runner), cancelNow);
                const std::string err = "failed to claim trigger input before launch";
                (void)ownerStore.finishJobRow(jobId, "failed", err, stamp);
                (void)ownerStore.updateRegistrationColumns(reg.id, Json{{"last_error", err}});
                return {{}, false, wire::WireError::make(ErrorCode::Internal, err)};
            }
            if (options.forceReleaseFenceFailureForTest) {
                spawned.runner->abortLaunchFence();
            }
            if (!spawned.runner->releaseLaunchFence()) {
                spawned.runner->abortLaunchFence();
                const std::atomic<bool> cancelNow{true};
                (void)waitForSpawnedRunner(std::move(*spawned.runner), cancelNow);
                (void)ownerStore.releaseInputClaim(input.id, jobId);
                const std::string err = "failed to release launch fence";
                (void)ownerStore.finishJobRow(jobId, "failed", err, stamp);
                (void)ownerStore.updateRegistrationColumns(reg.id, Json{{"last_error", err}});
                return {{}, false, wire::WireError::make(ErrorCode::Internal, err)};
            }
            if (options.onAfterReleaseFenceForTest) {
                options.onAfterReleaseFenceForTest(spawned.runner->pid);
            }
            (void)ownerStore.finalizeInputClaim(input.id, jobId);
            spawnedRunner = std::make_shared<SpawnedRunner>(std::move(*spawned.runner));
        } else {
            if (!ownerStore.createJobRow(jobId, reg.userId, wf->id, wf->projectId, wf->name, wf->graphJson, params, stamp, "running",
                                         initialWorkerId)) {
                const std::string err = "failed to create job row";
                (void)ownerStore.updateRegistrationColumns(reg.id, Json{{"last_error", err}});
                return {{}, false, wire::WireError::make(ErrorCode::Internal, err)};
            }
            if (!ownerStore.markInputProcessed(input.id, stamp)) {
                const std::string err = "failed to mark trigger input processed";
                (void)ownerStore.finishJobRow(jobId, "failed", err, stamp);
                (void)ownerStore.updateRegistrationColumns(reg.id, Json{{"last_error", err}});
                return {{}, false, wire::WireError::make(ErrorCode::Internal, err)};
            }
        }

        inflightInputs.insert(input.inputId);
        rState.running += 1;
        activeJobCount.fetch_add(1, std::memory_order_relaxed);
        notifyActiveChangedIfNeeded();

        const std::string regId = reg.id;
        const std::string regKind = reg.kind;
        const std::string inputId = input.inputId;
        const std::string wfProjectId = wf->projectId;
        const std::string userId = reg.userId;

        auto activeJob = std::make_unique<ActiveJob>();
        activeJob->jobId = jobId;
        activeJob->cancelFlag = cancelFlag;
        auto finishedFlag = activeJob->finished;
        std::weak_ptr<Impl> weakSelf = shared_from_this();

        activeJob->thread = std::thread([weakSelf, spec = std::move(spec), cancelFlag, finishedFlag,
                                         injectedRunner = std::move(injectedRunner),
                                         spawnedRunner = std::move(spawnedRunner), regId, regKind, inputId, wfProjectId,
                                         userId]() mutable {
            TriggerJobResult result;
            try {
                if (injectedRunner) {
                    result = injectedRunner(spec, *cancelFlag);
                } else {
                    result = waitForSpawnedRunner(std::move(*spawnedRunner), *cancelFlag);
                }
            } catch (const std::exception& ex) {
                result = TriggerJobResult{"failed", ex.what()};
            } catch (...) {
                result = TriggerJobResult{"failed", "trigger job runner threw an unknown exception"};
            }

            if (auto self = weakSelf.lock()) {
                {
                    const std::lock_guard lock(self->jobsMutex);
                    finishedFlag->store(true, std::memory_order_release);
                }
                self->jobsCv.notify_all();
                self->post([self, jobId = spec.jobId, wfId = spec.workflowId, regId, regKind, inputId, wfProjectId, userId,
                            result = std::move(result)]() {
                    self->settleCompletedJob(jobId, wfId, regId, regKind, inputId, wfProjectId, userId, result);
                });
            } else {
                finishedFlag->store(true, std::memory_order_release);
            }
        });

        std::vector<std::unique_ptr<ActiveJob>> finishedJobs;
        {
            const std::lock_guard lock(jobsMutex);
            finishedJobs = takeFinishedJobsLocked();
            jobs.push_back(std::move(activeJob));
        }
        joinJobs(finishedJobs);

        return DispatchAttempt{jobId, false, std::nullopt};
    }

    void settleCompletedJob(const std::string& jobId, const std::string& workflowId, const std::string& regId, const std::string& regKind,
                            const std::string& inputId, const std::string& projectId, const std::string& userId,
                            const TriggerJobResult& result) {
        const std::int64_t currentMs = nowMs();
        const std::string stamp = triggers::isoFromMs(currentMs);

        if (auto scoped = tryStoreFor(userId)) {
            recordJobOutcome(scoped->store, jobId, workflowId, regId, regKind, projectId, userId, result, stamp);
        }

        inflightInputs.erase(inputId);
        if (auto it = regStates.find(regId); it != regStates.end() && it->second.running > 0) {
            it->second.running -= 1;
        }
        activeJobCount.fetch_sub(1, std::memory_order_relaxed);
        refreshEnabledFlag();

        std::vector<std::unique_ptr<ActiveJob>> finishedJobs;
        {
            const std::lock_guard lock(jobsMutex);
            finishedJobs = takeFinishedJobsLocked();
        }
        joinJobs(finishedJobs);
        jobsCv.notify_all();

        if (!isStopping()) {
            runDispatchPass();
        }
    }

    void runDispatchPass() {
        if (isStopping()) return;
        const auto regs = listAllOwnersEnabled();
        for (const auto& reg : regs) {
            if (isStopping()) return;
            auto scoped = tryStoreFor(reg.userId);
            if (!scoped) continue;
            const auto inputs = scoped->store.findUnprocessedInputs(reg.workflowId, reg.nodeId, kDispatchBatchSize);
            for (const auto& input : inputs) {
                if (isStopping()) return;
                const auto attempt = dispatchOneInput(reg, input);
                if (attempt.deferred) break;
                if (const auto waiterIt = queuedFireWaiters.find(input.inputId); waiterIt != queuedFireWaiters.end()) {
                    auto cb = std::move(waiterIt->second);
                    queuedFireWaiters.erase(waiterIt);
                    TriggerRpcOutcome outcome;
                    outcome.active = computeActive();
                    if (attempt.jobId) {
                        outcome.result = Json{{"job_id", *attempt.jobId}};
                    } else if (attempt.refusal) {
                        outcome.error = *attempt.refusal;
                    } else {
                        outcome.error = wire::WireError::make(ErrorCode::Internal, "Failed to dispatch queued trigger input");
                    }
                    cb(std::move(outcome));
                }
            }
        }
    }

    void runSweepCycle() {
        if (isStopping()) return;
        runScheduleSweep();
        runFileWatchSweep();
        runDispatchPass();
        refreshEnabledFlag();
    }

    void workerLoop() {
        refreshEnabledFlag();
        // Run an initial sweep immediately on startup when backgroundSweeps is enabled
        // so already-enabled schedules/file-watches resume without waiting a full interval.
        if (options.backgroundSweeps && hasEnabledTriggers.load(std::memory_order_relaxed)) {
            try {
                runSweepCycle();
            } catch (...) {
                std::fprintf(stderr, "nodetool-scheduler: unexpected exception in initial trigger sweep\n");
            }
        }
        auto nextSweep = std::chrono::steady_clock::now() + options.sweepInterval;

        for (;;) {
            std::deque<std::function<void()>> batch;
            bool doSweep = false;
            {
                std::unique_lock lock(queueMutex);
                if (tasks.empty() && !wakeRequested && !stopping) {
                    if (options.backgroundSweeps) {
                        queueCv.wait_until(lock, nextSweep, [&] { return stopping || wakeRequested || !tasks.empty(); });
                    } else {
                        queueCv.wait(lock, [&] { return stopping || wakeRequested || !tasks.empty(); });
                    }
                }
                batch.swap(tasks);
                if (wakeRequested) {
                    wakeRequested = false;
                    if (options.backgroundSweeps) doSweep = true;
                }
                if (options.backgroundSweeps && std::chrono::steady_clock::now() >= nextSweep) {
                    doSweep = true;
                }
                if (stopping && batch.empty()) break;
            }

            for (auto& task : batch) {
                try {
                    task();
                } catch (...) {
                    std::fprintf(stderr, "nodetool-scheduler: unexpected exception in trigger task\n");
                }
            }

            if (doSweep && !isStopping()) {
                try {
                    runSweepCycle();
                } catch (...) {
                    std::fprintf(stderr, "nodetool-scheduler: unexpected exception in trigger sweep\n");
                }
                nextSweep = std::chrono::steady_clock::now() + options.sweepInterval;
            }
        }

        for (const auto& [regId, watched] : watches) {
            persistWatchCursor(regId, watched);
        }
        watches.clear();

        for (auto& [inputId, cb] : queuedFireWaiters) {
            TriggerRpcOutcome outcome;
            outcome.error = wire::WireError::make(ErrorCode::ShuttingDown, "trigger scheduler is shutting down");
            cb(std::move(outcome));
        }
        queuedFireWaiters.clear();
    }
};

fs::path SchedulerService::discoverGraphRunner(const fs::path& explicitPath) {
    if (!explicitPath.empty() && isExecutableFile(explicitPath)) return explicitPath;
    // NOLINTNEXTLINE(concurrency-mt-unsafe): startup-only env read
    if (const char* env = std::getenv("NODETOOL_GRAPH_RUNNER_PATH"); env != nullptr && env[0] != '\0') {
        const fs::path p(env);
        if (isExecutableFile(p)) return p;
    }

#if defined(_WIN32)
    constexpr const char* kBin = "nodetool-graph-runner.exe";
#else
    constexpr const char* kBin = "nodetool-graph-runner";
#endif
    const fs::path exeDir = currentExecutableDir();
    if (!exeDir.empty()) {
        const std::array<fs::path, 7> candidates{
            exeDir / kBin,
            exeDir / "../Helpers" / kBin,
            exeDir / "graph-runner" / kBin,
            exeDir / "../graph-runner" / kBin,
            exeDir / "../../graph-runner/build" / kBin,
            exeDir / "../../../graph-runner/build" / kBin,
            exeDir / "../../node-editor/build-release/graph-runner" / kBin,
        };
        for (const auto& candidate : candidates) {
            if (isExecutableFile(candidate)) {
                std::error_code ec;
                return fs::weakly_canonical(candidate, ec);
            }
        }
    }
    return {};
}

Result<std::unique_ptr<SchedulerService>> SchedulerService::open(Options options) {
    if (options.client == nullptr) {
        return Error{Errc::Invalid, "SchedulerService requires a connected daemon Client", {}};
    }
    if (options.graphRunner.empty()) {
        options.graphRunner = discoverGraphRunner();
    }

    auto impl = std::make_shared<Impl>(std::move(options));
    // Reconcile interrupted/orphaned scheduler jobs BEFORE enabling sweeps or dispatching new inputs (W2-2, FS-10).
    if (auto reconciled = impl->reconcileInterruptedJobs(); !reconciled) {
        return reconciled.error();
    }
    const bool initialActive = impl->hasAnyEnabledTriggers();
    impl->hasEnabledTriggers.store(initialActive, std::memory_order_relaxed);
    impl->lastReportedActive.store(initialActive, std::memory_order_relaxed);
    impl->workerThread = std::thread([impl] { impl->workerLoop(); });
    return std::make_unique<SchedulerService>(std::move(impl));
}

SchedulerService::SchedulerService(std::shared_ptr<Impl> impl) : m_impl(std::move(impl)) {}

SchedulerService::~SchedulerService() {
    if (m_impl) {
        (void)shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(5));
    }
}

void SchedulerService::notify() {
    if (!m_impl) return;
    {
        const std::lock_guard lock(m_impl->queueMutex);
        if (m_impl->stopping) return;
        m_impl->wakeRequested = true;
    }
    m_impl->queueCv.notify_one();
}

bool SchedulerService::hasActiveWork() const noexcept {
    return m_impl && m_impl->computeActive();
}

void SchedulerService::handleRpc(std::string method, std::string userId, Json params,
                                 std::function<void(TriggerRpcOutcome)> done) {
    if (method == "triggers.listByWorkflow") {
        std::string workflowId = stringOf(params, "workflowId");
        if (workflowId.empty()) workflowId = stringOf(params, "workflow_id");
        if (workflowId.empty()) {
            done(TriggerRpcOutcome{wire::WireError::make(ErrorCode::Validation, "workflowId is required"), Json::object(), hasActiveWork()});
            return;
        }
        listByWorkflow(std::move(userId), std::move(workflowId), std::move(done));
        return;
    }
    if (method == "triggers.running" || method == "jobs.triggersRunning") {
        listRunning(std::move(userId), std::move(done));
        return;
    }
    if (method == "triggers.start" || method == "jobs.triggerStart") {
        const std::string id = stringOf(params, "id");
        if (id.empty()) {
            done(TriggerRpcOutcome{wire::WireError::make(ErrorCode::Validation, "id is required"), Json::object(), hasActiveWork()});
            return;
        }
        startTrigger(std::move(userId), id, std::move(done));
        return;
    }
    if (method == "triggers.stop" || method == "jobs.triggerStop") {
        const std::string id = stringOf(params, "id");
        if (id.empty()) {
            done(TriggerRpcOutcome{wire::WireError::make(ErrorCode::Validation, "id is required"), Json::object(), hasActiveWork()});
            return;
        }
        stopTrigger(std::move(userId), id, std::move(done));
        return;
    }
    if (method == "triggers.fire") {
        std::string regId = stringOf(params, "registrationId");
        if (regId.empty()) regId = stringOf(params, "registration_id");
        if (regId.empty()) regId = stringOf(params, "id");
        if (regId.empty()) {
            done(TriggerRpcOutcome{wire::WireError::make(ErrorCode::Validation, "registrationId is required"), Json::object(), hasActiveWork()});
            return;
        }
        Json payload = Json::object();
        if (params.is_object() && params.contains("payload") && !params["payload"].is_null()) {
            payload = params["payload"];
        }
        std::optional<std::string> idemKey;
        if (params.is_object()) {
            if (const auto it = params.find("idempotencyKey"); it != params.end() && it->is_string()) {
                idemKey = it->get<std::string>();
            } else if (const auto it2 = params.find("idempotency_key"); it2 != params.end() && it2->is_string()) {
                idemKey = it2->get<std::string>();
            }
        }
        fireTrigger(std::move(userId), std::move(regId), std::move(payload), std::move(idemKey), std::move(done));
        return;
    }
    if (method == "jobs.cancel") {
        std::string jobId = stringOf(params, "id");
        if (jobId.empty()) jobId = stringOf(params, "jobId");
        if (jobId.empty()) jobId = stringOf(params, "job_id");
        if (jobId.empty()) {
            done(TriggerRpcOutcome{wire::WireError::make(ErrorCode::Validation, "id is required"), Json::object(), hasActiveWork()});
            return;
        }
        cancelJob(std::move(userId), std::move(jobId), std::move(done));
        return;
    }
    done(TriggerRpcOutcome{wire::WireError::make(ErrorCode::Unsupported, "unknown trigger method " + method), Json::object(), hasActiveWork()});
}

void SchedulerService::listByWorkflow(std::string userId, std::string workflowId, std::function<void(TriggerRpcOutcome)> done) {
    m_impl->post([impl = m_impl, userId = std::move(userId), workflowId = std::move(workflowId), done = std::move(done)]() {
        TriggerRpcOutcome outcome;
        try {
            auto scoped = impl->requireStoreFor(userId);
            outcome.result = scoped.store.listByWorkflow(userId, workflowId, impl->nowMs());
        } catch (const Refusal& refusal) {
            outcome.error = refusal.error;
        } catch (const std::exception& ex) {
            outcome.error = wire::WireError::make(ErrorCode::Internal, ex.what());
        }
        outcome.active = impl->computeActive();
        done(std::move(outcome));
    });
}

void SchedulerService::listRunning(std::string userId, std::function<void(TriggerRpcOutcome)> done) {
    m_impl->post([impl = m_impl, userId = std::move(userId), done = std::move(done)]() {
        TriggerRpcOutcome outcome;
        try {
            auto scoped = impl->requireStoreFor(userId);
            outcome.result = scoped.store.listRunning(userId);
        } catch (const Refusal& refusal) {
            outcome.error = refusal.error;
        } catch (const std::exception& ex) {
            outcome.error = wire::WireError::make(ErrorCode::Internal, ex.what());
        }
        outcome.active = impl->computeActive();
        done(std::move(outcome));
    });
}

void SchedulerService::startTrigger(std::string userId, std::string id, std::function<void(TriggerRpcOutcome)> done) {
    m_impl->post([impl = m_impl, userId = std::move(userId), id = std::move(id), done = std::move(done)]() {
        TriggerRpcOutcome outcome;
        try {
            auto scoped = impl->requireStoreFor(userId);
            outcome.result = scoped.store.startTrigger(userId, id, impl->nowMs());
            impl->refreshEnabledFlag();
            if (impl->options.backgroundSweeps) {
                impl->runFileWatchSweep();
            }
        } catch (const Refusal& refusal) {
            outcome.error = refusal.error;
        } catch (const std::exception& ex) {
            outcome.error = wire::WireError::make(ErrorCode::Internal, ex.what());
        }
        outcome.active = impl->computeActive();
        done(std::move(outcome));
    });
}

void SchedulerService::stopTrigger(std::string userId, std::string id, std::function<void(TriggerRpcOutcome)> done) {
    m_impl->post([impl = m_impl, userId = std::move(userId), id = std::move(id), done = std::move(done)]() {
        TriggerRpcOutcome outcome;
        try {
            auto scoped = impl->requireStoreFor(userId);
            const Json reg = scoped.store.stopTrigger(userId, id, impl->nowMs());
            const std::string fullId = reg.value("id", std::string());
            if (const auto wit = impl->watches.find(fullId); wit != impl->watches.end()) {
                impl->persistWatchCursor(fullId, wit->second);
                impl->watches.erase(wit);
            }
            outcome.result = reg;
            impl->refreshEnabledFlag();
        } catch (const Refusal& refusal) {
            outcome.error = refusal.error;
        } catch (const std::exception& ex) {
            outcome.error = wire::WireError::make(ErrorCode::Internal, ex.what());
        }
        outcome.active = impl->computeActive();
        done(std::move(outcome));
    });
}

void SchedulerService::fireTrigger(std::string userId, std::string registrationId, Json payload,
                                   std::optional<std::string> idempotencyKey, std::function<void(TriggerRpcOutcome)> done) {
    m_impl->post([impl = m_impl, userId = std::move(userId), registrationId = std::move(registrationId), payload = std::move(payload),
                  idempotencyKey = std::move(idempotencyKey), done = std::move(done)]() mutable {
        TriggerRpcOutcome outcome;
        try {
            auto scoped = impl->requireStoreFor(userId);
            const auto fire = scoped.store.prepareManualFire(userId, registrationId, payload, idempotencyKey, impl->nowMs());
            const auto input = scoped.store.findUnprocessedInputByInputId(fire.inputId);
            if (!input) {
                outcome.error = wire::WireError::make(ErrorCode::Conflict, "This idempotency key was already fired");
                outcome.active = impl->computeActive();
                done(std::move(outcome));
                return;
            }
            const auto attempt = impl->dispatchOneInput(fire.registration, *input);
            if (attempt.deferred) {
                impl->queuedFireWaiters[fire.inputId] = std::move(done);
                return;
            }
            if (attempt.jobId) {
                outcome.result = Json{{"job_id", *attempt.jobId}};
            } else if (attempt.refusal) {
                outcome.error = *attempt.refusal;
            } else {
                outcome.error = wire::WireError::make(ErrorCode::Internal, "Trigger input could not be dispatched");
            }
        } catch (const Refusal& refusal) {
            outcome.error = refusal.error;
        } catch (const std::exception& ex) {
            outcome.error = wire::WireError::make(ErrorCode::Internal, ex.what());
        }
        outcome.active = impl->computeActive();
        done(std::move(outcome));
    });
}

void SchedulerService::cancelJob(std::string userId, std::string jobId, std::function<void(TriggerRpcOutcome)> done) {
    m_impl->post([impl = m_impl, userId = std::move(userId), jobId = std::move(jobId), done = std::move(done)]() {
        TriggerRpcOutcome outcome;
        try {
            auto scoped = impl->requireStoreFor(userId);
            const auto result = scoped.store.cancelJob(userId, jobId, impl->nowMs());
            if (result.transitioned) {
                impl->cancelJobProcess(result.jobId);
            }
            outcome.result = result.response;
        } catch (const Refusal& refusal) {
            outcome.error = refusal.error;
        } catch (const std::exception& ex) {
            outcome.error = wire::WireError::make(ErrorCode::Internal, ex.what());
        }
        outcome.active = impl->computeActive();
        done(std::move(outcome));
    });
}

void SchedulerService::runSweepNowForTest() {
    std::mutex m;
    std::condition_variable cv;
    bool done = false;
    m_impl->post([impl = m_impl, &m, &cv, &done]() {
        impl->runSweepCycle();
        // Notify under the lock: the waiter can return and destroy `cv` as
        // soon as it sees `done`, so a notify after the unlock races with
        // that destruction (TSan, tst_daemon_triggers).
        const std::lock_guard lock(m);
        done = true;
        cv.notify_one();
    });
    std::unique_lock lock(m);
    cv.wait(lock, [&] { return done; });
}

void SchedulerService::waitForIdleForTest(std::chrono::milliseconds timeout) {
    const auto deadline = std::chrono::steady_clock::now() + timeout;
    for (;;) {
        {
            std::unique_lock lock(m_impl->jobsMutex);
            const auto allDone = [&] {
                return std::all_of(m_impl->jobs.begin(), m_impl->jobs.end(),
                                   [](const auto& j) { return j->finished && j->finished->load(std::memory_order_acquire); });
            };
            if (!m_impl->jobsCv.wait_until(lock, deadline, allDone)) return;
        }
        std::mutex m;
        std::condition_variable cv;
        bool flushed = false;
        m_impl->post([&]() {
            const std::lock_guard lock(m);
            flushed = true;
            cv.notify_one();
        });
        {
            std::unique_lock lock(m);
            if (!cv.wait_until(lock, deadline, [&] { return flushed; })) return;
        }
        if (m_impl->activeJobCount.load(std::memory_order_relaxed) == 0) return;
        if (std::chrono::steady_clock::now() >= deadline) return;
    }
}

ShutdownStatus SchedulerService::shutdown(std::chrono::steady_clock::time_point deadline) {
    if (!m_impl) return ShutdownStatus::Complete;

    // FS-1: fence new dispatches and stop the worker thread BEFORE the final cancel/join pass
    // so no new ActiveJob can be launched after jobs are cancelled and joined.
    {
        const std::lock_guard lock(m_impl->queueMutex);
        m_impl->stopping = true;
    }
    m_impl->queueCv.notify_one();

    // Signal any already-running jobs immediately so they begin unwinding while workerThread exits.
    {
        const std::lock_guard lock(m_impl->jobsMutex);
        for (auto& job : m_impl->jobs) {
            if (job->cancelFlag) job->cancelFlag->store(true, std::memory_order_relaxed);
        }
    }

    if (m_impl->workerThread.joinable()) {
        m_impl->workerThread.join();
    }

    // workerThread has exited: no further jobs can be added to m_impl->jobs.
    std::vector<std::unique_ptr<Impl::ActiveJob>> finishedJobs;
    bool anyUnjoined = false;
    {
        std::unique_lock lock(m_impl->jobsMutex);
        for (auto& job : m_impl->jobs) {
            if (job->cancelFlag) job->cancelFlag->store(true, std::memory_order_relaxed);
        }
        const auto allDone = [&] {
            return std::all_of(m_impl->jobs.begin(), m_impl->jobs.end(),
                               [](const auto& j) { return j->finished && j->finished->load(std::memory_order_acquire); });
        };
        (void)m_impl->jobsCv.wait_until(lock, deadline, allDone);
        finishedJobs = m_impl->takeFinishedJobsLocked();
        anyUnjoined = !m_impl->jobs.empty();
    }
    Impl::joinJobs(finishedJobs);

    return anyUnjoined ? ShutdownStatus::TimedOut : ShutdownStatus::Complete;
}

} // namespace nodetool::daemon::scheduler
