#include "trigger_service.h"

#include "store_common.h"

#include "nodetool/daemon/transport.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <condition_variable>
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
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#endif

namespace nodetool::daemon::server {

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
    if (const char* env = std::getenv("NODETOOL_GUEST_BUNDLE"); env != nullptr && env[0] != '\0') {
        std::error_code ec;
        if (fs::is_regular_file(env, ec)) return fs::path(env);
    }
    const fs::path runnerDir = runnerPath.parent_path();
    const std::array<fs::path, 6> candidates{
        runnerDir / "guest.js",
        runnerDir / "modules" / "guest.js",
        runnerDir / "../Resources/guest.js",
        runnerDir / "../graph-runner/guest.js",
        runnerDir / "../../graph-runner/build/guest.js",
        runnerDir / "../../../graph-runner/build/guest.js",
    };
    for (const auto& candidate : candidates) {
        std::error_code ec;
        if (!candidate.empty() && fs::is_regular_file(candidate, ec) && !ec) {
            return fs::weakly_canonical(candidate, ec);
        }
    }
    return {};
}

// Glob matcher supporting '*', '**', and '?'.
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
                              const std::vector<std::string>& ignorePatterns) {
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
            out.entries.emplace(watchPath.generic_string(), ScannedEntry{mtimeMs, ec ? 0 : sz, false});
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
        out.entries.emplace(absPath.generic_string(), ScannedEntry{mtimeMs, sz, isDir});
    };

    if (recursive) {
        fs::recursive_directory_iterator it(watchPath, fs::directory_options::skip_permission_denied, ec);
        fs::recursive_directory_iterator end;
        for (; !ec && it != end; it.increment(ec)) {
            if (out.entries.size() >= kCatchUpSnapshotCap) {
                out.truncated = true;
                break;
            }
            visitEntry(*it);
        }
    } else {
        fs::directory_iterator it(watchPath, fs::directory_options::skip_permission_denied, ec);
        fs::directory_iterator end;
        for (; !ec && it != end; it.increment(ec)) {
            if (out.entries.size() >= kCatchUpSnapshotCap) {
                out.truncated = true;
                break;
            }
            visitEntry(*it);
        }
    }
    return out;
}

// Default runner: invokes `nodetool-graph-runner run ...` as a child process.
TriggerJobResult runGraphRunnerSubprocess(const TriggerJobSpec& spec, const std::atomic<bool>& cancelFlag) {
    if (spec.graphRunner.empty() || !isExecutableFile(spec.graphRunner)) {
        return TriggerJobResult{"failed", "nodetool-graph-runner executable not found"};
    }

    // Write workflow graph JSON to a temporary file under dataDir/tmp/ and remove on scope exit.
    const fs::path tmpDir = spec.dataDir.empty() ? fs::temp_directory_path() : (spec.dataDir / "tmp");
    std::error_code ec;
    fs::create_directories(tmpDir, ec);
    const fs::path graphFile = tmpDir / ("trigger-" + spec.jobId + ".json");
    struct TempCleanup {
        fs::path path;
        explicit TempCleanup(fs::path p) : path(std::move(p)) {}
        TempCleanup(const TempCleanup&) = delete;
        TempCleanup& operator=(const TempCleanup&) = delete;
        TempCleanup(TempCleanup&&) = delete;
        TempCleanup& operator=(TempCleanup&&) = delete;
        ~TempCleanup() {
            std::error_code removeEc;
            fs::remove(path, removeEc);
        }
    } cleanup(graphFile);

    {
        std::ofstream out(graphFile, std::ios::binary | std::ios::trunc);
        if (!out) return TriggerJobResult{"failed", "failed to write temporary workflow graph file"};
        out << spec.graphJson;
        out.flush();
        if (!out) return TriggerJobResult{"failed", "failed to flush temporary workflow graph file"};
    }

    const std::string paramsStr = spec.params.dump();
    const std::string triggerEventStr = spec.triggerEvent.dump();
    const fs::path guestBundle = discoverGuestBundle(spec.graphRunner);

#if !defined(_WIN32)
    int stdoutPipe[2]{-1, -1};
    int stderrPipe[2]{-1, -1};
    if (::pipe(stdoutPipe) != 0) return TriggerJobResult{"failed", "failed to create stdout pipe"};
    if (::pipe(stderrPipe) != 0) {
        ::close(stdoutPipe[0]);
        ::close(stdoutPipe[1]);
        return TriggerJobResult{"failed", "failed to create stderr pipe"};
    }

    std::vector<std::string> args;
    args.push_back(spec.graphRunner.string());
    args.push_back("run");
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

    const pid_t pid = ::fork();
    if (pid < 0) {
        ::close(stdoutPipe[0]);
        ::close(stdoutPipe[1]);
        ::close(stderrPipe[0]);
        ::close(stderrPipe[1]);
        return TriggerJobResult{"failed", "fork failed while starting nodetool-graph-runner"};
    }

    if (pid == 0) {
        ::dup2(stdoutPipe[1], STDOUT_FILENO);
        ::dup2(stderrPipe[1], STDERR_FILENO);
        ::close(stdoutPipe[0]);
        ::close(stdoutPipe[1]);
        ::close(stderrPipe[0]);
        ::close(stderrPipe[1]);

        if (!guestBundle.empty() && std::getenv("NODETOOL_GUEST_BUNDLE") == nullptr) {
            ::setenv("NODETOOL_GUEST_BUNDLE", guestBundle.c_str(), 0);
        }

        std::vector<char*> argv;
        argv.reserve(args.size() + 1);
        for (auto& arg : args) argv.push_back(arg.data());
        argv.push_back(nullptr);
        ::execv(spec.graphRunner.c_str(), argv.data());
        ::_exit(127);
    }

    ::close(stdoutPipe[1]);
    ::close(stderrPipe[1]);
    (void)::fcntl(stdoutPipe[0], F_SETFL, O_NONBLOCK);
    (void)::fcntl(stderrPipe[0], F_SETFL, O_NONBLOCK);

    std::string stdoutBuf;
    std::string stderrBuf;
    bool stdoutOpen = true;
    bool stderrOpen = true;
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
                constexpr std::size_t kMaxOutputBytes = std::size_t{2} * 1024 * 1024;
                constexpr std::size_t kKeepOutputBytes = std::size_t{1024} * 1024;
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
                (void)::kill(pid, SIGTERM);
                termSent = true;
                termSentAt = std::chrono::steady_clock::now();
            } else if (std::chrono::steady_clock::now() - termSentAt > std::chrono::seconds(2)) {
                (void)::kill(pid, SIGKILL);
            }
        }

        std::array<pollfd, 2> fds{};
        nfds_t nfds = 0;
        if (stdoutOpen) fds[nfds++] = pollfd{stdoutPipe[0], POLLIN, 0};
        if (stderrOpen) fds[nfds++] = pollfd{stderrPipe[0], POLLIN, 0};

        if (nfds > 0) {
            (void)::poll(fds.data(), nfds, 50);
            if (stdoutOpen) drainFd(stdoutPipe[0], stdoutBuf, stdoutOpen);
            if (stderrOpen) drainFd(stderrPipe[0], stderrBuf, stderrOpen);
        } else {
            std::this_thread::sleep_for(std::chrono::milliseconds(20));
        }

        if (!reaped) {
            const pid_t r = ::waitpid(pid, &waitStatus, WNOHANG);
            if (r == pid) {
                reaped = true;
                if (stdoutOpen) drainFd(stdoutPipe[0], stdoutBuf, stdoutOpen);
                if (stderrOpen) drainFd(stderrPipe[0], stderrBuf, stderrOpen);
                stdoutOpen = false;
                stderrOpen = false;
            } else if (r < 0 && errno != EINTR) {
                reaped = true;
                stdoutOpen = false;
                stderrOpen = false;
            }
        }
    }

    ::close(stdoutPipe[0]);
    ::close(stderrPipe[0]);

    if (cancelFlag.load(std::memory_order_relaxed)) {
        return TriggerJobResult{"cancelled", std::nullopt};
    }

    // Parse NDJSON stdout lines for a terminal job_update message.
    std::optional<std::string> terminalStatus;
    std::optional<std::string> terminalError;
    std::istringstream lines(stdoutBuf);
    std::string line;
    while (std::getline(lines, line)) {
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

    if (WIFEXITED(waitStatus) && WEXITSTATUS(waitStatus) == 0) {
        return TriggerJobResult{"completed", std::nullopt};
    }
    std::string errMsg = "nodetool-graph-runner exited abnormally";
    if (WIFEXITED(waitStatus)) {
        errMsg = "nodetool-graph-runner exited with status " + std::to_string(WEXITSTATUS(waitStatus));
    } else if (WIFSIGNALED(waitStatus)) {
        errMsg = "nodetool-graph-runner killed by signal " + std::to_string(WTERMSIG(waitStatus));
    }
    if (!stderrBuf.empty()) {
        errMsg += ": " + stderrBuf.substr(0, std::min<std::size_t>(stderrBuf.size(), 512));
    }
    return TriggerJobResult{"failed", std::move(errMsg)};
#else
    (void)cancelFlag;
    (void)paramsStr;
    (void)triggerEventStr;
    (void)guestBundle;
    return TriggerJobResult{"failed", "Windows subprocess trigger runner is not implemented yet"};
#endif
}

} // namespace

struct TriggerService::Impl {
    Options options;
    store::Db db;

    std::mutex queueMutex;
    std::condition_variable queueCv;
    std::deque<std::function<void()>> tasks;
    bool wakeRequested = false;
    bool stopping = false;

    std::atomic<bool> hasEnabledTriggers{false};
    std::atomic<int> activeJobCount{0};

    // Guarded by worker thread only:
    struct PendingFileEvent {
        std::string eventType;
        bool isDir = false;
        std::int64_t mtimeMs = 0;
        std::int64_t lastSeenMs = 0;
    };
    struct WatchedRegistration {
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

    // Guarded by jobsMutex (shared between worker thread and job threads):
    struct ActiveJob {
        std::string jobId;
        std::shared_ptr<std::atomic<bool>> cancelFlag;
        std::thread thread;
        bool finished = false;
    };
    std::mutex jobsMutex;
    std::condition_variable jobsCv;
    std::vector<std::unique_ptr<ActiveJob>> jobs;

    std::thread workerThread;

    std::int64_t nowMs() const {
        return options.nowMs ? options.nowMs() : triggers::nowEpochMs();
    }

    void emitEvent(wire::ChangeEvent ev) {
        if (options.onEvent) options.onEvent(std::move(ev));
    }

    void post(std::function<void()> task) {
        {
            const std::lock_guard lock(queueMutex);
            if (stopping) return;
            tasks.push_back(std::move(task));
        }
        queueCv.notify_one();
    }

    void refreshEnabledFlag() {
        hasEnabledTriggers.store(triggers::hasEnabledTriggers(db.get()), std::memory_order_relaxed);
    }

    void reapFinishedJobsLocked() {
        auto it = jobs.begin();
        while (it != jobs.end()) {
            if ((*it)->finished) {
                if ((*it)->thread.joinable()) (*it)->thread.join();
                it = jobs.erase(it);
            } else {
                ++it;
            }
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

    // Persists catch-up snapshot to `trigger_registrations.cursor`.
    void persistWatchCursor(const std::string& registrationId, const WatchedRegistration& watched) {
        if (!watched.catchUp) return;
        Json entries = Json::object();
        for (const auto& [path, info] : watched.snapshot) {
            entries[path] = info.mtimeMs;
        }
        Json snapshotJson{{"entries", std::move(entries)}};
        (void)triggers::updateRegistrationColumns(db.get(), registrationId, Json{{"cursor", snapshotJson.dump()}});
    }

    void deliverFileEvent(const triggers::TriggerRegistrationRow& reg, const std::string& eventType, const std::string& filePath, bool isDir,
                          const std::string& inputId, std::int64_t currentMs) {
        const std::string stamp = triggers::isoFromMs(currentMs);
        const Json payload{
            {"event", eventType},
            {"path", filePath},
            {"dest_path", ""},
            {"is_directory", isDir},
            {"timestamp", stamp},
        };
        (void)triggers::deliverTriggerInput(db.get(), reg.workflowId, reg.nodeId, inputId, payload, currentMs);
        (void)triggers::updateRegistrationColumns(db.get(), reg.id, Json{{"last_fired_at", stamp}, {"last_error", nullptr}});
    }

    void runScheduleSweep() {
        const std::int64_t currentMs = nowMs();
        const auto regs = triggers::listEnabledByKind(db.get(), "schedule");
        for (const auto& reg : regs) {
            // Skip EmailTrigger rows (out of scope for daemon local poller).
            if (const auto wf = triggers::loadWorkflow(db.get(), reg.userId, reg.workflowId)) {
                if (const auto nodeType = triggers::findNodeTypeInGraph(wf->graphJson, reg.nodeId)) {
                    if (*nodeType == triggers::kEmailTriggerNodeType) continue;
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

            (void)triggers::deliverTriggerInput(db.get(), reg.workflowId, reg.nodeId, inputId, payload, currentMs);
            (void)triggers::updateRegistrationColumns(db.get(), reg.id, Json{{"last_fired_at", stamp}, {"last_error", nullptr}});
        }
    }

    void runFileWatchSweep() {
        const std::int64_t currentMs = nowMs();
        const auto regs = triggers::listEnabledByKind(db.get(), "file_watch");
        std::unordered_set<std::string> activeIds;
        for (const auto& reg : regs) activeIds.insert(reg.id);

        // Detach watchers for removed/disabled registrations (persisting catch-up cursors).
        for (auto it = watches.begin(); it != watches.end();) {
            if (activeIds.find(it->first) == activeIds.end()) {
                persistWatchCursor(it->first, it->second);
                it = watches.erase(it);
            } else {
                ++it;
            }
        }

        for (const auto& reg : regs) {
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

            ScanResult scan = scanWatchDirectory(watchPath, recursive, patterns, ignorePatterns);
            if (scan.error) {
                (void)triggers::updateRegistrationColumns(db.get(), reg.id, Json{{"last_error", *scan.error}});
                continue;
            }

            if (existingIt == watches.end()) {
                WatchedRegistration state;
                state.configKey = cfgKey;
                state.watchPath = watchPath;
                state.recursive = recursive;
                state.patterns = patterns;
                state.ignorePatterns = ignorePatterns;
                state.events = eventsSet;
                state.debounceMs = debounceMs;
                state.catchUp = catchUp;

                // Optional downtime catch-up against persisted `cursor`.
                if (catchUp && reg.cursor && !reg.cursor->empty()) {
                    const Json prevJson = Json::parse(*reg.cursor, nullptr, false);
                    if (prevJson.is_object() && prevJson.contains("entries") && prevJson["entries"].is_object()) {
                        const auto& prevEntries = prevJson["entries"];
                        for (const auto& [pathStr, cur] : scan.entries) {
                            const auto pit = prevEntries.find(pathStr);
                            if (pit == prevEntries.end() || !pit->is_number()) {
                                if (eventsSet.count("created") > 0) {
                                    const std::string inputId = reg.id + ":catchup:created:" + pathStr + ":" + std::to_string(cur.mtimeMs);
                                    deliverFileEvent(reg, "created", pathStr, cur.isDir, inputId, currentMs);
                                }
                            } else if (pit->get<std::int64_t>() != cur.mtimeMs && !cur.isDir) {
                                if (eventsSet.count("modified") > 0) {
                                    const std::string inputId = reg.id + ":catchup:modified:" + pathStr + ":" + std::to_string(cur.mtimeMs);
                                    deliverFileEvent(reg, "modified", pathStr, cur.isDir, inputId, currentMs);
                                }
                            }
                        }
                        for (const auto& [pathStr, _val] : prevEntries.items()) {
                            if (scan.entries.find(pathStr) == scan.entries.end()) {
                                if (eventsSet.count("deleted") > 0) {
                                    const std::string inputId = reg.id + ":catchup:deleted:" + pathStr + ":" + std::to_string(currentMs);
                                    deliverFileEvent(reg, "deleted", pathStr, false, inputId, currentMs);
                                }
                            }
                        }
                    }
                }

                state.snapshot = std::move(scan.entries);
                if (scan.truncated) {
                    (void)triggers::updateRegistrationColumns(
                        db.get(), reg.id, Json{{"last_error", "File watch snapshot truncated at 10000 entries"}});
                } else if (reg.lastError && reg.lastError->starts_with("Watch path")) {
                    (void)triggers::updateRegistrationColumns(db.get(), reg.id, Json{{"last_error", nullptr}});
                }
                watches.emplace(reg.id, std::move(state));
                continue;
            }

            // Diff existing snapshot vs fresh scan.
            auto& state = existingIt->second;
            state.patterns = patterns;
            state.ignorePatterns = ignorePatterns;
            state.events = eventsSet;
            state.debounceMs = debounceMs;
            state.catchUp = catchUp;

            const auto recordChange = [&](const std::string& pathStr, const std::string& eventType, bool isDir, std::int64_t mtimeMs) {
                if (state.events.count(eventType) == 0) return;
                if (state.debounceMs <= 0) {
                    const std::string inputId = reg.id + ":fw:" + eventType + ":" + pathStr + ":" + std::to_string(mtimeMs);
                    deliverFileEvent(reg, eventType, pathStr, isDir, inputId, currentMs);
                } else {
                    state.pending[pathStr] = PendingFileEvent{eventType, isDir, mtimeMs, currentMs};
                }
            };

            for (const auto& [pathStr, cur] : scan.entries) {
                const auto prevIt = state.snapshot.find(pathStr);
                if (prevIt == state.snapshot.end()) {
                    recordChange(pathStr, "created", cur.isDir, cur.mtimeMs);
                } else if (!cur.isDir && (prevIt->second.mtimeMs != cur.mtimeMs || prevIt->second.size != cur.size)) {
                    recordChange(pathStr, "modified", false, cur.mtimeMs);
                }
            }
            for (const auto& [pathStr, prev] : state.snapshot) {
                if (scan.entries.find(pathStr) == scan.entries.end()) {
                    recordChange(pathStr, "deleted", prev.isDir, currentMs);
                }
            }

            // Flush debounced events whose quiet period has elapsed.
            for (auto pit = state.pending.begin(); pit != state.pending.end();) {
                if (currentMs - pit->second.lastSeenMs >= state.debounceMs) {
                    const std::string inputId =
                        reg.id + ":fw:" + pit->second.eventType + ":" + pit->first + ":" + std::to_string(pit->second.mtimeMs);
                    deliverFileEvent(reg, pit->second.eventType, pit->first, pit->second.isDir, inputId, currentMs);
                    pit = state.pending.erase(pit);
                } else {
                    ++pit;
                }
            }

            state.snapshot = std::move(scan.entries);
        }
    }

    // Attempts to accept & dispatch one unprocessed input for `reg`.
    // Returns the accepted `jobId`, or nullopt if deferred/skipped/failed.
    struct DispatchAttempt {
        std::optional<std::string> jobId;
        bool deferred = false; // concurrency == "queue" and registration is busy
        std::optional<wire::WireError> refusal;
    };

    DispatchAttempt dispatchOneInput(const triggers::TriggerRegistrationRow& reg, const triggers::TriggerInputRow& input) {
        if (inflightInputs.count(input.inputId) > 0) return {};

        const std::int64_t currentMs = nowMs();
        const std::string stamp = triggers::isoFromMs(currentMs);

        // Bounds check before starting a run (expires_at, max_runs).
        const auto bounds = triggers::checkTriggerBounds(reg, currentMs);
        if (!bounds.allowed) {
            const std::string reason = bounds.reason.value_or("disabled");
            (void)triggers::updateRegistrationColumns(db.get(), reg.id, Json{{"enabled", 0}, {"disabled_reason", reason}});
            (void)triggers::markInputProcessed(db.get(), input.id, stamp);
            refreshEnabledFlag();
            return {{}, false, wire::WireError::make(ErrorCode::Validation, "Trigger disabled: " + reason)};
        }

        const std::string policy = readConcurrencyPolicy(reg.configJson);
        auto& rState = regStates[reg.id];
        if (rState.running > 0) {
            if (policy == "skip") {
                (void)triggers::markInputProcessed(db.get(), input.id, stamp);
                return {{}, false, wire::WireError::make(ErrorCode::Conflict, "Trigger skipped while another run is active")};
            }
            if (policy == "queue") {
                return {{}, true, std::nullopt};
            }
        }

        // Load workflow graph.
        const auto wf = triggers::loadWorkflow(db.get(), reg.userId, reg.workflowId);
        if (!wf) {
            (void)triggers::updateRegistrationColumns(db.get(), reg.id, Json{{"last_error", "Workflow not found"}});
            return {{}, false, wire::WireError::make(ErrorCode::NotFound, "Workflow not found")};
        }

        const std::string jobId = transport::randomHex32();
        const Json params = triggers::triggerRunParams(reg, currentMs);
        const Json triggerEvent{
            {"node_id", reg.nodeId},
            {"payload", input.payload},
            {"input_id", input.inputId},
        };

        // Create Job row and mark trigger input processed on acceptance.
        if (!triggers::createJobRow(db.get(), jobId, reg.userId, wf->id, wf->projectId, wf->name, wf->graphJson, params, stamp)) {
            const std::string err = std::string("failed to create job row: ") + sqlite3_errmsg(db.get());
            (void)triggers::updateRegistrationColumns(db.get(), reg.id, Json{{"last_error", err}});
            return {{}, false, wire::WireError::make(ErrorCode::Internal, err)};
        }
        (void)triggers::markInputProcessed(db.get(), input.id, stamp);

        inflightInputs.insert(input.inputId);
        rState.running += 1;
        activeJobCount.fetch_add(1, std::memory_order_relaxed);

        // Notify UI that a new job row was created.
        {
            wire::ChangeEvent ev;
            ev.kind = "job";
            ev.id = jobId;
            ev.projectId = store::answeredProject(reg.userId, wf->projectId);
            ev.change = wire::Change::Created;
            ev.revision = wire::Revision{stamp, std::nullopt};
            ev.ownerId = reg.userId;
            emitEvent(std::move(ev));
        }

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

        const std::string regId = reg.id;
        const std::string regKind = reg.kind;
        const std::string inputId = input.inputId;
        const std::string wfProjectId = wf->projectId;
        const std::string userId = reg.userId;
        auto cancelFlag = std::make_shared<std::atomic<bool>>(false);
        auto runner = options.jobRunner ? options.jobRunner : JobRunnerFn(runGraphRunnerSubprocess);

        auto activeJob = std::make_unique<ActiveJob>();
        activeJob->jobId = jobId;
        activeJob->cancelFlag = cancelFlag;
        ActiveJob* activeJobPtr = activeJob.get();

        activeJob->thread = std::thread([this, spec = std::move(spec), cancelFlag, runner = std::move(runner), activeJobPtr, regId, regKind, inputId,
                                         wfProjectId, userId]() {
            TriggerJobResult result;
            try {
                result = runner(spec, *cancelFlag);
            } catch (const std::exception& ex) {
                result = TriggerJobResult{"failed", ex.what()};
            } catch (...) {
                result = TriggerJobResult{"failed", "trigger job runner threw an unknown exception"};
            }

            {
                const std::lock_guard lock(jobsMutex);
                activeJobPtr->finished = true;
            }
            jobsCv.notify_all();

            post([this, jobId = spec.jobId, wfId = spec.workflowId, regId, regKind, inputId, wfProjectId, userId, result = std::move(result)]() {
                settleCompletedJob(jobId, wfId, regId, regKind, inputId, wfProjectId, userId, result);
            });
        });

        {
            const std::lock_guard lock(jobsMutex);
            reapFinishedJobsLocked();
            jobs.push_back(std::move(activeJob));
        }

        return DispatchAttempt{jobId, false, std::nullopt};
    }

    void settleCompletedJob(const std::string& jobId, const std::string& workflowId, const std::string& regId, const std::string& regKind,
                            const std::string& inputId, const std::string& projectId, const std::string& userId,
                            const TriggerJobResult& result) {
        const std::int64_t currentMs = nowMs();
        const std::string stamp = triggers::isoFromMs(currentMs);

        (void)triggers::finishJobRow(db.get(), jobId, result.status, result.error, stamp);

        // Settle trigger registration state.
        if (auto reg = triggers::getRegistration(db.get(), regId)) {
            const bool stampFiredAt = (regKind != "schedule" && regKind != "file_watch");
            std::optional<std::string> outcomeError;
            if (result.status != "completed") {
                outcomeError = result.error.value_or(result.status == "cancelled" ? "Workflow run cancelled" : "Workflow run failed");
            }
            const auto disabled = triggers::settleTriggerOutcome(*reg, triggers::TriggerOutcome{outcomeError, stampFiredAt, stamp});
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
            (void)triggers::updateRegistrationColumns(db.get(), reg->id, patch);

            // Notify UI of workflow trigger status update if it auto-disabled or errored.
            if (disabled || outcomeError) {
                wire::ChangeEvent wfEv;
                wfEv.kind = "workflow";
                wfEv.id = workflowId;
                wfEv.projectId = store::answeredProject(userId, projectId);
                wfEv.change = wire::Change::Updated;
                wfEv.revision = wire::Revision{stamp, std::nullopt};
                wfEv.ownerId = userId;
                emitEvent(std::move(wfEv));
            }
        }

        // Notify UI that the job row reached a terminal state.
        {
            wire::ChangeEvent jobEv;
            jobEv.kind = "job";
            jobEv.id = jobId;
            jobEv.projectId = store::answeredProject(userId, projectId);
            jobEv.change = wire::Change::Updated;
            jobEv.revision = wire::Revision{stamp, std::nullopt};
            jobEv.ownerId = userId;
            emitEvent(std::move(jobEv));
        }

        inflightInputs.erase(inputId);
        if (auto it = regStates.find(regId); it != regStates.end() && it->second.running > 0) {
            it->second.running -= 1;
        }
        activeJobCount.fetch_sub(1, std::memory_order_relaxed);
        refreshEnabledFlag();

        {
            const std::lock_guard lock(jobsMutex);
            reapFinishedJobsLocked();
        }
        jobsCv.notify_all();

        // Drain any inputs queued behind this registration.
        bool isStopping = false;
        {
            const std::lock_guard lock(queueMutex);
            isStopping = stopping;
        }
        if (!isStopping) {
            runDispatchPass();
        }
    }

    void runDispatchPass() {
        const auto regs = triggers::listAllEnabled(db.get());
        for (const auto& reg : regs) {
            const auto inputs = triggers::findUnprocessedInputs(db.get(), reg.workflowId, reg.nodeId, kDispatchBatchSize);
            for (const auto& input : inputs) {
                const auto attempt = dispatchOneInput(reg, input);
                if (attempt.deferred) {
                    // Registration is busy under `queue` policy; wait until active run settles.
                    break;
                }
                if (const auto waiterIt = queuedFireWaiters.find(input.inputId); waiterIt != queuedFireWaiters.end()) {
                    auto cb = std::move(waiterIt->second);
                    queuedFireWaiters.erase(waiterIt);
                    TriggerRpcOutcome outcome;
                    if (attempt.jobId) {
                        outcome.payload = Json{{"job_id", *attempt.jobId}}.dump();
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
        runScheduleSweep();
        runFileWatchSweep();
        runDispatchPass();
        refreshEnabledFlag();
    }

    void workerLoop() {
        refreshEnabledFlag();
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
                    // Each RPC handler traps its own errors; never kill the worker thread.
                    std::fprintf(stderr, "nodetool-daemon: unexpected exception in trigger task\n");
                }
            }

            if (doSweep && !stopping) {
                try {
                    runSweepCycle();
                } catch (...) {
                    // Transient DB or filesystem hiccup must not stop future sweeps.
                    std::fprintf(stderr, "nodetool-daemon: unexpected exception in trigger sweep\n");
                }
                nextSweep = std::chrono::steady_clock::now() + options.sweepInterval;
            }
        }

        // Persist catch-up file-watch cursors on clean shutdown.
        for (const auto& [regId, watched] : watches) {
            persistWatchCursor(regId, watched);
        }
        watches.clear();

        // Fail any unresolved queued fire waiters cleanly.
        for (auto& [inputId, cb] : queuedFireWaiters) {
            TriggerRpcOutcome outcome;
            outcome.error = wire::WireError::make(ErrorCode::ShuttingDown, "daemon is shutting down");
            cb(std::move(outcome));
        }
        queuedFireWaiters.clear();
    }
};

std::filesystem::path TriggerService::discoverGraphRunner(const std::filesystem::path& explicitPath) {
    if (!explicitPath.empty() && isExecutableFile(explicitPath)) return explicitPath;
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

Result<std::unique_ptr<TriggerService>> TriggerService::open(Options options) {
    std::string error;
    auto db = store::openDb(options.database, false, &error);
    if (!db) return Error{Errc::Internal, "the trigger service did not open the database: " + error, {}};
    (void)sqlite3_busy_timeout(db.get(), 30000);
    (void)savesql::exec(db.get(), "PRAGMA journal_mode = WAL");
    (void)savesql::exec(db.get(), "PRAGMA synchronous = NORMAL");

    if (options.graphRunner.empty()) {
        options.graphRunner = discoverGraphRunner();
    }

    auto impl = std::make_unique<Impl>();
    impl->options = std::move(options);
    impl->db = std::move(db);
    impl->hasEnabledTriggers.store(triggers::hasEnabledTriggers(impl->db.get()), std::memory_order_relaxed);
    impl->workerThread = std::thread([ptr = impl.get()] { ptr->workerLoop(); });
    return std::unique_ptr<TriggerService>(new TriggerService(std::move(impl)));
}

TriggerService::TriggerService(std::unique_ptr<Impl> impl) : m_impl(std::move(impl)) {}

TriggerService::~TriggerService() {
    if (m_impl) {
        (void)shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(5));
    }
}

void TriggerService::notify() {
    if (!m_impl) return;
    {
        const std::lock_guard lock(m_impl->queueMutex);
        if (m_impl->stopping) return;
        m_impl->wakeRequested = true;
    }
    m_impl->queueCv.notify_one();
}

bool TriggerService::hasActiveWork() const noexcept {
    if (!m_impl) return false;
    return m_impl->hasEnabledTriggers.load(std::memory_order_relaxed) ||
           m_impl->activeJobCount.load(std::memory_order_relaxed) > 0;
}

void TriggerService::listByWorkflow(std::string userId, std::string workflowId, std::function<void(TriggerRpcOutcome)> done) {
    m_impl->post([this, userId = std::move(userId), workflowId = std::move(workflowId), done = std::move(done)]() {
        TriggerRpcOutcome outcome;
        try {
            outcome.payload = triggers::listByWorkflow(m_impl->db.get(), userId, workflowId, m_impl->nowMs()).dump();
        } catch (const store::Refusal& refusal) {
            outcome.error = refusal.error;
        } catch (const std::exception& ex) {
            outcome.error = wire::WireError::make(ErrorCode::Internal, ex.what());
        }
        done(std::move(outcome));
    });
}

void TriggerService::listRunning(std::string userId, std::function<void(TriggerRpcOutcome)> done) {
    m_impl->post([this, userId = std::move(userId), done = std::move(done)]() {
        TriggerRpcOutcome outcome;
        try {
            outcome.payload = triggers::listRunning(m_impl->db.get(), userId).dump();
        } catch (const store::Refusal& refusal) {
            outcome.error = refusal.error;
        } catch (const std::exception& ex) {
            outcome.error = wire::WireError::make(ErrorCode::Internal, ex.what());
        }
        done(std::move(outcome));
    });
}

void TriggerService::startTrigger(std::string userId, std::string id, std::function<void(TriggerRpcOutcome)> done) {
    m_impl->post([this, userId = std::move(userId), id = std::move(id), done = std::move(done)]() {
        TriggerRpcOutcome outcome;
        try {
            const Json reg = triggers::startTrigger(m_impl->db.get(), userId, id, m_impl->nowMs());
            outcome.payload = reg.dump();
            m_impl->refreshEnabledFlag();
            if (m_impl->options.backgroundSweeps) {
                m_impl->runFileWatchSweep();
            }
            if (reg.contains("workflow_id") && reg["workflow_id"].is_string()) {
                wire::ChangeEvent ev;
                ev.kind = "workflow";
                ev.id = reg["workflow_id"].get<std::string>();
                ev.change = wire::Change::Updated;
                ev.revision = wire::Revision{store::nowIso(), std::nullopt};
                ev.ownerId = userId;
                outcome.events.push_back(std::move(ev));
            }
        } catch (const store::Refusal& refusal) {
            outcome.error = refusal.error;
        } catch (const std::exception& ex) {
            outcome.error = wire::WireError::make(ErrorCode::Internal, ex.what());
        }
        done(std::move(outcome));
    });
}

void TriggerService::stopTrigger(std::string userId, std::string id, std::function<void(TriggerRpcOutcome)> done) {
    m_impl->post([this, userId = std::move(userId), id = std::move(id), done = std::move(done)]() {
        TriggerRpcOutcome outcome;
        try {
            const Json reg = triggers::stopTrigger(m_impl->db.get(), userId, id);
            const std::string fullId = reg.value("id", std::string());
            if (const auto wit = m_impl->watches.find(fullId); wit != m_impl->watches.end()) {
                m_impl->persistWatchCursor(fullId, wit->second);
                m_impl->watches.erase(wit);
            }
            outcome.payload = reg.dump();
            m_impl->refreshEnabledFlag();
            if (reg.contains("workflow_id") && reg["workflow_id"].is_string()) {
                wire::ChangeEvent ev;
                ev.kind = "workflow";
                ev.id = reg["workflow_id"].get<std::string>();
                ev.change = wire::Change::Updated;
                ev.revision = wire::Revision{store::nowIso(), std::nullopt};
                ev.ownerId = userId;
                outcome.events.push_back(std::move(ev));
            }
        } catch (const store::Refusal& refusal) {
            outcome.error = refusal.error;
        } catch (const std::exception& ex) {
            outcome.error = wire::WireError::make(ErrorCode::Internal, ex.what());
        }
        done(std::move(outcome));
    });
}

void TriggerService::fireTrigger(std::string userId, std::string registrationId, nlohmann::json payload,
                                 std::optional<std::string> idempotencyKey, std::function<void(TriggerRpcOutcome)> done) {
    m_impl->post([this, userId = std::move(userId), registrationId = std::move(registrationId), payload = std::move(payload),
                  idempotencyKey = std::move(idempotencyKey), done = std::move(done)]() mutable {
        TriggerRpcOutcome outcome;
        try {
            const auto fire = triggers::prepareManualFire(m_impl->db.get(), userId, registrationId, payload, idempotencyKey, m_impl->nowMs());
            const auto input = triggers::findUnprocessedInputByInputId(m_impl->db.get(), fire.inputId);
            if (!input) {
                outcome.error = wire::WireError::make(ErrorCode::Conflict, "This idempotency key was already fired");
                done(std::move(outcome));
                return;
            }
            const auto attempt = m_impl->dispatchOneInput(fire.registration, *input);
            if (attempt.deferred) {
                m_impl->queuedFireWaiters[fire.inputId] = std::move(done);
                return;
            }
            if (attempt.jobId) {
                outcome.payload = Json{{"job_id", *attempt.jobId}}.dump();
            } else if (attempt.refusal) {
                outcome.error = *attempt.refusal;
            } else {
                outcome.error = wire::WireError::make(ErrorCode::Internal, "Trigger input could not be dispatched");
            }
        } catch (const store::Refusal& refusal) {
            outcome.error = refusal.error;
        } catch (const std::exception& ex) {
            outcome.error = wire::WireError::make(ErrorCode::Internal, ex.what());
        }
        done(std::move(outcome));
    });
}

void TriggerService::cancelJob(std::string userId, std::string jobId, std::function<void(TriggerRpcOutcome)> done) {
    m_impl->post([this, userId = std::move(userId), jobId = std::move(jobId), done = std::move(done)]() {
        TriggerRpcOutcome outcome;
        try {
            const auto result = triggers::cancelJob(m_impl->db.get(), userId, jobId);
            if (result.transitioned) {
                m_impl->cancelJobProcess(result.jobId);
                wire::ChangeEvent ev;
                ev.kind = "job";
                ev.id = result.jobId;
                ev.projectId = store::answeredProject(userId, result.projectId);
                ev.change = wire::Change::Updated;
                ev.revision = wire::Revision{store::nowIso(), std::nullopt};
                ev.ownerId = userId;
                outcome.events.push_back(std::move(ev));
            }
            outcome.payload = result.response.dump();
        } catch (const store::Refusal& refusal) {
            outcome.error = refusal.error;
        } catch (const std::exception& ex) {
            outcome.error = wire::WireError::make(ErrorCode::Internal, ex.what());
        }
        done(std::move(outcome));
    });
}

void TriggerService::runSweepNowForTest() {
    std::mutex m;
    std::condition_variable cv;
    bool done = false;
    m_impl->post([&]() {
        m_impl->runSweepCycle();
        {
            const std::lock_guard lock(m);
            done = true;
        }
        cv.notify_one();
    });
    std::unique_lock lock(m);
    cv.wait(lock, [&] { return done; });
}

void TriggerService::waitForIdleForTest(std::chrono::milliseconds timeout) {
    const auto deadline = std::chrono::steady_clock::now() + timeout;
    for (;;) {
        // Wait for all active job threads to finish.
        {
            std::unique_lock lock(m_impl->jobsMutex);
            const auto allDone = [&] {
                return std::all_of(m_impl->jobs.begin(), m_impl->jobs.end(), [](const auto& j) { return j->finished; });
            };
            if (!m_impl->jobsCv.wait_until(lock, deadline, allDone)) return;
        }
        // Flush the worker queue so settlement tasks have completed.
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

ShutdownStatus TriggerService::shutdown(std::chrono::steady_clock::time_point deadline) {
    if (!m_impl) return ShutdownStatus::Complete;

    // 1. Signal every active job to cancel immediately.
    {
        const std::lock_guard lock(m_impl->jobsMutex);
        for (auto& job : m_impl->jobs) {
            if (job->cancelFlag) job->cancelFlag->store(true, std::memory_order_relaxed);
        }
    }

    // 2. Wait for job threads to exit and join them.
    {
        std::unique_lock lock(m_impl->jobsMutex);
        const auto allDone = [&] {
            return std::all_of(m_impl->jobs.begin(), m_impl->jobs.end(), [](const auto& j) { return j->finished; });
        };
        (void)m_impl->jobsCv.wait_until(lock, deadline, allDone);
        if (allDone()) {
            m_impl->reapFinishedJobsLocked();
        }
    }

    // 3. Stop worker loop and join worker thread.
    {
        const std::lock_guard lock(m_impl->queueMutex);
        m_impl->stopping = true;
    }
    m_impl->queueCv.notify_one();

    if (m_impl->workerThread.joinable()) {
        m_impl->workerThread.join();
    }

    // Final join of any job threads that finished during worker drain.
    bool anyUnjoined = false;
    {
        const std::lock_guard lock(m_impl->jobsMutex);
        for (auto& job : m_impl->jobs) {
            if (job->finished && job->thread.joinable()) {
                job->thread.join();
            } else if (job->thread.joinable()) {
                anyUnjoined = true;
            }
        }
        if (!anyUnjoined) m_impl->jobs.clear();
    }

    if (anyUnjoined) return ShutdownStatus::TimedOut;
    m_impl->db.reset();
    return ShutdownStatus::Complete;
}

} // namespace nodetool::daemon::server
