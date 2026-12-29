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
#include <crt_externs.h>
#include <mach-o/dyld.h>
#endif

#if !defined(_WIN32)
#include <cerrno>
#include <csignal>
#include <dirent.h>
#include <fcntl.h>
#include <poll.h>
#include <sys/resource.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <unistd.h>
#if !defined(__APPLE__)
extern char** environ;
#endif
#if defined(__linux__)
#include <sys/syscall.h>
#endif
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

std::string trimAscii(std::string_view input) {
    const std::size_t first = input.find_first_not_of(" \t\r\n");
    if (first == std::string_view::npos) return {};
    const std::size_t last = input.find_last_not_of(" \t\r\n");
    return std::string(input.substr(first, last - first + 1));
}

std::string firstEnvNonEmpty(std::initializer_list<const char*> names) {
    for (const char* name : names) {
        // NOLINTNEXTLINE(concurrency-mt-unsafe): startup-only env read
        if (const char* env = std::getenv(name); env != nullptr && env[0] != '\0') {
            std::string trimmed = trimAscii(env);
            if (!trimmed.empty()) return trimmed;
        }
    }
    return {};
}

std::string redactSecret(std::string text, std::string_view secret) {
    if (secret.empty() || text.empty()) return text;
    constexpr std::string_view kRedacted = "[REDACTED]";
    std::size_t pos = 0;
    while ((pos = text.find(secret, pos)) != std::string::npos) {
        text.replace(pos, secret.size(), kRedacted);
        pos += kRedacted.size();
    }
    return text;
}

// Appends a streamed chunk while redacting `secret` across chunk boundaries
// BEFORE applying the ring-buffer size cap (ASTRA-F-CPP-5).
void appendOutputRedacted(std::string& dst, std::string_view chunk, std::string_view secret,
                          std::size_t maxBytes, std::size_t keepBytes) {
    if (!chunk.empty()) {
        const std::size_t prevSize = dst.size();
        dst.append(chunk.data(), chunk.size());
        if (!secret.empty()) {
            constexpr std::string_view kRedacted = "[REDACTED]";
            const std::size_t scanFrom =
                prevSize >= secret.size() ? (prevSize - (secret.size() - 1)) : 0;
            std::size_t pos = scanFrom;
            while ((pos = dst.find(secret, pos)) != std::string::npos) {
                dst.replace(pos, secret.size(), kRedacted);
                pos += kRedacted.size();
            }
        }
    }
    if (dst.size() > maxBytes) {
        const std::size_t keep = std::max(keepBytes, secret.size());
        if (dst.size() > keep) {
            dst.erase(0, dst.size() - keep);
        }
    }
}

#if !defined(_WIN32)
std::vector<std::string> buildRunnerChildEnv(const std::string& pythonWorkerToken) {
    std::vector<std::string> envStrings;
#if defined(__APPLE__)
    char** const rawEnv = *_NSGetEnviron();
#else
    char** const rawEnv = environ;
#endif
    if (rawEnv != nullptr) {
        for (char** p = rawEnv; *p != nullptr; ++p) {
            const std::string_view entry(*p);
            if (entry.starts_with("NODETOOL_PYTHON_WORKER_TOKEN=") ||
                entry.starts_with("NODETOOL_WORKER_TOKEN=")) {
                continue;
            }
            envStrings.emplace_back(entry);
        }
    }
    if (!pythonWorkerToken.empty()) {
        envStrings.push_back("NODETOOL_PYTHON_WORKER_TOKEN=" + pythonWorkerToken);
    }
    return envStrings;
}
#else
std::vector<wchar_t> buildWideRunnerChildEnv(const std::wstring& pythonWorkerToken) {
    std::vector<std::wstring> entries;
    if (LPWCH raw = GetEnvironmentStringsW(); raw != nullptr) {
        for (const wchar_t* p = raw; *p != L'\0';) {
            const std::wstring entry(p);
            p += entry.size() + 1;
            const std::size_t eq = entry.find(L'=');
            if (eq != std::wstring::npos && eq > 0) {
                std::wstring key = entry.substr(0, eq);
                for (wchar_t& ch : key) {
                    if (ch >= L'a' && ch <= L'z') ch = static_cast<wchar_t>(ch - L'a' + L'A');
                }
                if (key == L"NODETOOL_PYTHON_WORKER_TOKEN" || key == L"NODETOOL_WORKER_TOKEN") {
                    continue;
                }
            }
            entries.push_back(entry);
        }
        FreeEnvironmentStringsW(raw);
    }
    if (!pythonWorkerToken.empty()) {
        entries.push_back(L"NODETOOL_PYTHON_WORKER_TOKEN=" + pythonWorkerToken);
    }
    std::vector<wchar_t> block;
    for (const auto& e : entries) {
        block.insert(block.end(), e.begin(), e.end());
        block.push_back(L'\0');
    }
    block.push_back(L'\0');
    return block;
}
#endif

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

// SCH-PERF-3: returns true when a directory itself (and its entire subtree) is ignored so
// recursive_directory_iterator::disable_recursion_pending() can prune it without descending.
bool isIgnoredDirectory(const std::vector<std::string>& ignorePatterns, const std::string& relPath, const std::string& baseName) {
    if (ignorePatterns.empty()) return false;
    if (matchesAnyPattern(ignorePatterns, relPath, baseName)) return true;
    const std::string relSlash = relPath + "/";
    for (const auto& pattern : ignorePatterns) {
        if (pattern.size() >= 3 && pattern.ends_with("/**") && matchesGlobImpl(pattern, relSlash)) {
            return true;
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

// Value struct describing one scanned file-watch entry (worker thread only).
struct ScannedEntry {
    std::int64_t mtimeMs = 0;
    std::uintmax_t size = 0;
    bool isDir = false;
    bool hasSize = true;
};

// SCH-LOCK-10 / ASTRA-R3-CORE-1: compute file mtime in epoch ms without per-file dual-clock jitter.
// Prefers dependent-template file_clock::to_sys / clock_cast<system_clock> (Linux/Windows/modern libc++)
// or POSIX stat() inode timestamps (macOS), falling back to a single per-sweep clock offset.
// Thread affinity: worker thread only (constructed per scan).
struct FileTimeConverter {
    std::chrono::system_clock::time_point sysAnchor{};
    fs::file_time_type fileAnchor{};

    FileTimeConverter() {
        sysAnchor = std::chrono::system_clock::now();
        fileAnchor = fs::file_time_type::clock::now();
    }

    std::int64_t toEpochMs(const fs::path& path, const fs::directory_entry* entry, std::error_code& ec) const {
        using FileClock = fs::file_time_type::clock;
        if constexpr (detail::HasFileClockToSys<FileClock> || detail::HasClockCastToSys<FileClock>) {
            const fs::file_time_type ft = entry ? entry->last_write_time(ec) : fs::last_write_time(path, ec);
            if (ec) return 0;
            const auto ms = detail::fileTimePointToSysEpochMs<FileClock>(ft);
            return ms.value_or(0);
        }
#if !defined(_WIN32)
        struct stat st{};
        if (::stat(path.c_str(), &st) == 0) {
            ec.clear();
#if defined(__APPLE__) || defined(__FreeBSD__) || defined(__NetBSD__) || defined(__OpenBSD__)
            return static_cast<std::int64_t>(st.st_mtimespec.tv_sec) * 1000 +
                   static_cast<std::int64_t>(st.st_mtimespec.tv_nsec) / 1'000'000;
#else
            return static_cast<std::int64_t>(st.st_mtim.tv_sec) * 1000 +
                   static_cast<std::int64_t>(st.st_mtim.tv_nsec) / 1'000'000;
#endif
        }
        ec = std::error_code(errno, std::generic_category());
        return 0;
#else
        using namespace std::chrono;
        const fs::file_time_type ft = entry ? entry->last_write_time(ec) : fs::last_write_time(path, ec);
        if (ec) return 0;
        const auto sctp = time_point_cast<milliseconds>(ft - fileAnchor + sysAnchor);
        return sctp.time_since_epoch().count();
#endif
    }
};

// Result of one directory scan (worker thread only).
struct ScanResult {
    std::unordered_map<std::string, ScannedEntry> entries;
    // Paths whose metadata failed to read during this scan (ASTRA-R3-CORE-10).
    std::unordered_set<std::string> inaccessiblePaths;
    // Trailing-slash prefixes of directories that could not be enumerated (e.g. EACCES).
    std::vector<std::string> inaccessibleDirPrefixes;
    bool truncated = false;
    // True when an iterator error (e.g. concurrent subdir rmdir) or shutdown aborted the walk early
    // (SCH-LOCK-4): deletion detection is suppressed so unvisited files are never emitted as deleted.
    bool incomplete = false;
    std::optional<std::string> error;
};

bool isPathInaccessible(const ScanResult& scan, const std::string& pathStr) {
    if (scan.inaccessiblePaths.contains(pathStr)) return true;
    for (const auto& prefix : scan.inaccessibleDirPrefixes) {
        if (pathStr.starts_with(prefix) ||
            (prefix.size() == pathStr.size() + 1 && prefix.starts_with(pathStr))) {
            return true;
        }
    }
    return false;
}

ScanResult scanWatchDirectory(const fs::path& watchPath, bool recursive, const std::vector<std::string>& patterns,
                              const std::vector<std::string>& ignorePatterns,
                              std::size_t snapshotCap = kCatchUpSnapshotCap,
                              const std::function<bool()>& shouldStop = {}) {
    ScanResult out;
    const FileTimeConverter mtimeConv;
    std::error_code ec;
    if (!fs::exists(watchPath, ec) || ec) {
        out.error = "Watch path does not exist: " + watchPath.string();
        return out;
    }
    if (fs::is_regular_file(watchPath, ec) && !ec) {
        const std::int64_t mtimeMs = mtimeConv.toEpochMs(watchPath, nullptr, ec);
        if (ec) {
            out.inaccessiblePaths.insert(watchPath.generic_string());
            out.incomplete = true;
            return out;
        }
        const auto sz = fs::file_size(watchPath, ec);
        if (ec) {
            out.inaccessiblePaths.insert(watchPath.generic_string());
            out.incomplete = true;
            return out;
        }
        const std::string name = watchPath.filename().generic_string();
        if (matchesAnyPattern(patterns, name, name) && !matchesAnyPattern(ignorePatterns, name, name)) {
            out.entries.emplace(watchPath.generic_string(), ScannedEntry{mtimeMs, sz, false, true});
        }
        return out;
    }
    if (!fs::is_directory(watchPath, ec) || ec) {
        out.error = "Watch path is neither file nor directory: " + watchPath.string();
        return out;
    }

    // ASTRA-R4-CORE-9: explicitly probe the watch root WITHOUT skip_permission_denied so an
    // unreadable watch root is marked incomplete instead of silently returning an empty range
    // and generating false deletions for every preserved baseline file.
    {
        std::error_code rootProbeEc;
        fs::directory_iterator rootProbe(watchPath, rootProbeEc);
        (void)rootProbe;
        if (rootProbeEc) {
            const std::string rootStr = watchPath.generic_string();
            out.inaccessibleDirPrefixes.push_back(rootStr.ends_with('/') ? rootStr : (rootStr + "/"));
            out.inaccessiblePaths.insert(rootStr);
            out.incomplete = true;
            return out;
        }
    }

    // SCH-PERF-3: cap total visited entries (including filtered entries) to bound scan time.
    const std::size_t visitCap =
        snapshotCap <= (std::numeric_limits<std::size_t>::max() / 10U) ? (snapshotCap * 10U) : snapshotCap;

    const auto visitEntry = [&](const fs::directory_entry& entry, fs::recursive_directory_iterator* recIt) {
        std::error_code entryEc;
        const fs::path absPath = entry.path();
        const std::string absStr = absPath.generic_string();
        // SCH-PERF-3: lexically_relative avoids extra stat/canonical syscalls per entry.
        const fs::path rel = absPath.lexically_relative(watchPath);
        const std::string relStr = rel.empty() ? absPath.filename().generic_string() : rel.generic_string();
        const std::string baseName = absPath.filename().generic_string();

        const bool isDir = entry.is_directory(entryEc);
        if (entryEc) {
            // ASTRA-R3-CORE-10: failed metadata observation must not silently produce a deletion.
            out.inaccessiblePaths.insert(absStr);
            if (entryEc != std::errc::no_such_file_or_directory) {
                out.incomplete = true;
            }
            return;
        }

        if (!ignorePatterns.empty()) {
            if (isDir && isIgnoredDirectory(ignorePatterns, relStr, baseName)) {
                if (recIt != nullptr) recIt->disable_recursion_pending();
                return;
            }
            if (!isDir && matchesAnyPattern(ignorePatterns, relStr, baseName)) return;
        }

        if (isDir && recIt != nullptr) {
            // ASTRA-R3-CORE-10: skip_permission_denied silently skips unreadable subdirectories
            // without reporting an iterator error. Probe readability explicitly so previous
            // entries underneath an inaccessible subtree are preserved instead of falsely deleted.
            std::error_code probeEc;
            fs::directory_iterator probe(absPath, probeEc);
            (void)probe;
            if (probeEc) {
                out.inaccessibleDirPrefixes.push_back(absStr + "/");
                out.inaccessiblePaths.insert(absStr);
                recIt->disable_recursion_pending();
                if (probeEc != std::errc::permission_denied) {
                    out.incomplete = true;
                }
                return;
            }
        }

        if (!matchesAnyPattern(patterns, relStr, baseName)) return;

        const std::int64_t mtimeMs = mtimeConv.toEpochMs(absPath, &entry, entryEc);
        if (entryEc) {
            // ASTRA-R3-CORE-10: preserve entries whose metadata cannot be observed.
            out.inaccessiblePaths.insert(absStr);
            out.incomplete = true;
            return;
        }
        std::uintmax_t sz = 0;
        if (!isDir) {
            sz = entry.file_size(entryEc);
            if (entryEc) {
                out.inaccessiblePaths.insert(absStr);
                out.incomplete = true;
                return;
            }
        }
        out.entries.emplace(absStr, ScannedEntry{mtimeMs, sz, isDir, true});
    };

    std::size_t visited = 0;
    if (recursive) {
        fs::recursive_directory_iterator it(watchPath, fs::directory_options::skip_permission_denied, ec);
        fs::recursive_directory_iterator end;
        if (ec) {
            out.incomplete = true;
            return out;
        }
        for (; !ec && it != end; it.increment(ec)) {
            if (shouldStop && shouldStop()) {
                out.incomplete = true;
                return out;
            }
            if (out.entries.size() >= snapshotCap || visited >= visitCap) {
                out.truncated = true;
                break;
            }
            ++visited;
            visitEntry(*it, &it);
        }
        if (ec) {
            // SCH-LOCK-4: mid-scan iterator error (e.g. concurrent subdir deletion) leaves
            // remaining entries unvisited; mark incomplete so untouched files are not marked deleted.
            out.incomplete = true;
        }
    } else {
        fs::directory_iterator it(watchPath, ec);
        fs::directory_iterator end;
        if (ec) {
            out.incomplete = true;
            return out;
        }
        for (; !ec && it != end; it.increment(ec)) {
            if (shouldStop && shouldStop()) {
                out.incomplete = true;
                return out;
            }
            if (out.entries.size() >= snapshotCap || visited >= visitCap) {
                out.truncated = true;
                break;
            }
            ++visited;
            visitEntry(*it, nullptr);
        }
        if (ec) {
            out.incomplete = true;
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

TriggerJobResult parseRunnerOutput(const std::string& stdoutBuf, const std::string& stderrBuf, bool terminationSent,
                                   bool exitedNormally, int exitCode, int signalNum,
                                   std::string_view secretToRedact = {}) {
    // ASTRA-R4-CORE-4: inspect terminal output and successful exit status BEFORE treating
    // shutdown/cancellation as "cancelled" so a subprocess that already completed its work
    // never loses durable trigger accounting (run_count, max_runs, last_fired_at).
    // ASTRA-F-CPP-5: redact secrets BEFORE truncating stderr to 512 bytes.
    const std::string redactedStderr = redactSecret(stderrBuf, secretToRedact);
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
                    terminalError = redactSecret(msg["error"].get<std::string>(), secretToRedact);
                }
            }
        } else if (msg.value("type", std::string()) == "error" && msg.contains("error") && msg["error"].is_string()) {
            terminalError = redactSecret(msg["error"].get<std::string>(), secretToRedact);
        }
    }

    if (terminalStatus) {
        if (*terminalStatus == "completed") {
            return TriggerJobResult{"completed", std::nullopt};
        }
        if (*terminalStatus == "cancelled") {
            return TriggerJobResult{"cancelled", std::nullopt};
        }
        if (*terminalStatus == "failed" && !terminalError) {
            terminalError = redactedStderr.empty()
                                ? "Workflow run failed"
                                : redactedStderr.substr(0, std::min<std::size_t>(redactedStderr.size(), 512));
        }
        return TriggerJobResult{*terminalStatus, terminalError};
    }

    if (exitedNormally && exitCode == 0) {
        return TriggerJobResult{"completed", std::nullopt};
    }
    if (terminationSent) {
        return TriggerJobResult{"cancelled", std::nullopt};
    }
    std::string errMsg = "nodetool-graph-runner exited abnormally";
    if (exitedNormally) {
        errMsg = "nodetool-graph-runner exited with status " + std::to_string(exitCode);
    } else if (signalNum > 0) {
        errMsg = "nodetool-graph-runner killed by signal " + std::to_string(signalNum);
    }
    if (!redactedStderr.empty()) {
        errMsg += ": " + redactedStderr.substr(0, std::min<std::size_t>(redactedStderr.size(), 512));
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

// Move-only RAII owner of a spawned graph-runner subprocess and its pipes/handles.
// Thread affinity: created on scheduler worker thread, then transferred uniquely to one job thread.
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

// Value result of spawning a graph-runner subprocess (worker thread only).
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
    if (!spec.pythonWorkerUrl.empty()) {
        args.push_back("--python-worker-url");
        args.push_back(spec.pythonWorkerUrl);
    }
    // ASTRA-F-CPP-2: pass spec.pythonWorkerToken via child environment
    // (NODETOOL_PYTHON_WORKER_TOKEN) instead of CLI argv.
    if (!spec.pythonWorkerCmd.empty()) {
        args.push_back("--python-worker-cmd");
        args.push_back(spec.pythonWorkerCmd);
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
    // SCH-LOCK-6: mark all pipe FDs FD_CLOEXEC immediately so concurrent fork()s never leak them.
    // dup2() in the child clears FD_CLOEXEC on STDOUT_FILENO and STDERR_FILENO.
    (void)::fcntl(stdoutPipe[0], F_SETFD, FD_CLOEXEC);
    (void)::fcntl(stdoutPipe[1], F_SETFD, FD_CLOEXEC);
    (void)::fcntl(stderrPipe[0], F_SETFD, FD_CLOEXEC);
    (void)::fcntl(stderrPipe[1], F_SETFD, FD_CLOEXEC);
    (void)::fcntl(fencePipe[0], F_SETFD, FD_CLOEXEC);
    (void)::fcntl(fencePipe[1], F_SETFD, FD_CLOEXEC);

    // Prepare argv and open-FD list BEFORE fork() so the child calls only async-signal-safe
    // functions, never inherits scheduler.lock or daemon client sockets, and avoids blind
    // close(3..65536) loops on every fork (SCH-LOCK-6).
    std::vector<char*> argv;
    argv.reserve(args.size() + 1);
    for (auto& arg : args) argv.push_back(arg.data());
    argv.push_back(nullptr);
    std::vector<std::string> envStrings = buildRunnerChildEnv(spec.pythonWorkerToken);
    std::vector<char*> envp;
    envp.reserve(envStrings.size() + 1);
    for (auto& entry : envStrings) envp.push_back(entry.data());
    envp.push_back(nullptr);
    const char* runnerExe = argv[0];
    long maxFd = ::sysconf(_SC_OPEN_MAX);
    if (maxFd < 0 || maxFd > 65536) maxFd = 65536;

    std::vector<int> fdsToClose;
    bool enumeratedFds = false;
#if !(defined(__linux__) && defined(__NR_close_range))
    if (DIR* dir = ::opendir("/dev/fd"); dir != nullptr) {
        const int dirFd = ::dirfd(dir);
        while (const dirent* ent = ::readdir(dir)) {
            if (ent->d_name[0] == '.') continue;
            int fdVal = -1;
            const std::string_view name(ent->d_name);
            const auto [ptr, convEc] = std::from_chars(name.data(), name.data() + name.size(), fdVal);
            if (convEc != std::errc() || ptr != name.data() + name.size()) continue;
            if (fdVal >= 3 && fdVal != dirFd && fdVal != fencePipe[0]) {
                fdsToClose.push_back(fdVal);
            }
        }
        ::closedir(dir);
        enumeratedFds = true;
    }
#endif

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
        // Restore default unblocked signal mask so runner subprocesses respond to SIGTERM/SIGINT
        // even when nodetool-scheduler blocks them for its scoped sigwait watcher (SCH-LOCK-2).
        sigset_t emptyMask;
        sigemptyset(&emptyMask);
        (void)::sigprocmask(SIG_SETMASK, &emptyMask, nullptr);
        // Place runner in its own process group so cancel and crash recovery can safely terminate it.
        (void)::setpgid(0, 0);
        (void)::dup2(stdoutPipe[1], STDOUT_FILENO);
        (void)::dup2(stderrPipe[1], STDERR_FILENO);
        const int keepFenceRd = fencePipe[0];
        bool closedBulk = false;
#if defined(__linux__) && defined(__NR_close_range)
        bool okLow = true;
        if (keepFenceRd > 3) {
            okLow = (::syscall(__NR_close_range, 3U, static_cast<unsigned int>(keepFenceRd - 1), 0U) == 0);
        }
        const bool okHigh = (::syscall(__NR_close_range, static_cast<unsigned int>(keepFenceRd + 1), ~0U, 0U) == 0);
        closedBulk = okLow && okHigh;
#endif
        if (!closedBulk) {
            if (enumeratedFds) {
                (void)::close(stdoutPipe[0]);
                (void)::close(stdoutPipe[1]);
                (void)::close(stderrPipe[0]);
                (void)::close(stderrPipe[1]);
                (void)::close(fencePipe[1]);
                for (const int fd : fdsToClose) {
                    if (fd != keepFenceRd) (void)::close(fd);
                }
            } else {
                for (int fd = 3; fd < maxFd; ++fd) {
                    if (fd != keepFenceRd) (void)::close(fd);
                }
            }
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
        ::execve(runnerExe, argv.data(), envp.data());
        ::_exit(127);
    }

    (void)::setpgid(pid, pid);
    ::close(stdoutPipe[1]);
    ::close(stderrPipe[1]);
    ::close(fencePipe[0]);
    (void)::fcntl(stdoutPipe[0], F_SETFL, O_NONBLOCK);
    (void)::fcntl(stderrPipe[0], F_SETFL, O_NONBLOCK);
    // Keep fence write end nonblocking so releaseLaunchFence() under jobsMutex can never block.
    (void)::fcntl(fencePipe[1], F_SETFL, O_NONBLOCK);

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
    if (!spec.pythonWorkerUrl.empty()) {
        wargs.push_back(L"--python-worker-url");
        wargs.push_back(utf8ToWide(spec.pythonWorkerUrl));
    }
    // ASTRA-F-CPP-2: pass spec.pythonWorkerToken via child environment
    // (NODETOOL_PYTHON_WORKER_TOKEN) instead of CLI command line.
    if (!spec.pythonWorkerCmd.empty()) {
        wargs.push_back(L"--python-worker-cmd");
        wargs.push_back(utf8ToWide(spec.pythonWorkerCmd));
    }

    std::wstring cmdLine;
    for (std::size_t i = 0; i < wargs.size(); ++i) {
        if (i > 0) cmdLine.push_back(L' ');
        cmdLine += quoteWindowsArg(wargs[i]);
    }
    const std::wstring exeWide = spec.graphRunner.wstring();
    std::vector<wchar_t> envBlock = buildWideRunnerChildEnv(utf8ToWide(spec.pythonWorkerToken));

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
                                   CREATE_NO_WINDOW | CREATE_SUSPENDED | CREATE_UNICODE_ENVIRONMENT,
                                   envBlock.data(), nullptr, &si, &pi);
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

TriggerJobResult waitForSpawnedRunner(SpawnedRunner&& spawned, const std::atomic<bool>& cancelFlag,
                                      std::string_view pythonWorkerToken = {}
#if defined(NODETOOL_DAEMON_TEST_HOOKS)
                                      ,
                                      const std::function<void()>& onBeforeParseResultForTest = {}
#endif
) {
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

    const auto drainFd = [pythonWorkerToken](int fd, std::string& dst, bool& openFlag) {
        std::array<char, 4096> chunk{};
        for (;;) {
            const ssize_t n = ::read(fd, chunk.data(), chunk.size());
            if (n > 0) {
                appendOutputRedacted(dst, std::string_view(chunk.data(), static_cast<std::size_t>(n)),
                                     pythonWorkerToken, kMaxOutputBytes, kKeepOutputBytes);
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

    const auto tryReap = [&]() {
        if (reaped) return;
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
    };

    while (stdoutOpen || stderrOpen || !reaped) {
        // ASTRA-R4-CORE-4: check if the subprocess already exited before signaling it so a
        // completed child is never marked terminationSent during concurrent shutdown.
        tryReap();
        if (reaped && !stdoutOpen && !stderrOpen) break;

        if (!reaped && cancelFlag.load(std::memory_order_acquire)) {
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

        tryReap();
    }

    runner.close();
#if defined(NODETOOL_DAEMON_TEST_HOOKS)
    if (onBeforeParseResultForTest) {
        onBeforeParseResultForTest();
    }
#endif
    const bool exitedNormally = WIFEXITED(waitStatus);
    const int exitCode = exitedNormally ? WEXITSTATUS(waitStatus) : -1;
    const int sigNum = WIFSIGNALED(waitStatus) ? WTERMSIG(waitStatus) : 0;
    TriggerJobResult res =
        parseRunnerOutput(stdoutBuf, stderrBuf, termSent, exitedNormally, exitCode, sigNum, pythonWorkerToken);
    if (res.error) {
        *res.error = redactSecret(std::move(*res.error), pythonWorkerToken);
    }
    return res;
#else
    auto drainPipe = [pythonWorkerToken](HANDLE pipe, std::string& dst, bool& openFlag) {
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
            appendOutputRedacted(dst, std::string_view(chunk.data(), static_cast<std::size_t>(readBytes)),
                                 pythonWorkerToken, kMaxOutputBytes, kKeepOutputBytes);
        }
    };

    bool stdoutOpen = runner.stdoutRead != nullptr;
    bool stderrOpen = runner.stderrRead != nullptr;
    bool terminated = false;
    bool exited = false;
    DWORD exitCode = 1;

    while (!exited) {
        if (WaitForSingleObject(runner.processHandle, 0) == WAIT_OBJECT_0) {
            exited = true;
            drainPipe(runner.stdoutRead, stdoutBuf, stdoutOpen);
            drainPipe(runner.stderrRead, stderrBuf, stderrOpen);
            (void)GetExitCodeProcess(runner.processHandle, &exitCode);
            break;
        }
        if (cancelFlag.load(std::memory_order_acquire) && !terminated) {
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
#if defined(NODETOOL_DAEMON_TEST_HOOKS)
    if (onBeforeParseResultForTest) {
        onBeforeParseResultForTest();
    }
#endif
    TriggerJobResult res =
        parseRunnerOutput(stdoutBuf, stderrBuf, terminated, true, static_cast<int>(exitCode), 0, pythonWorkerToken);
    if (res.error) {
        *res.error = redactSecret(std::move(*res.error), pythonWorkerToken);
    }
    return res;
#endif
}

// SCH-LOCK-10: bounded reap for a launch-fenced child that failed before execv().
// Never stalls the scheduler worker thread for 2+ seconds on launch error recovery.
void reapAbortedFencedRunner(SpawnedRunner&& spawned) {
    SpawnedRunner runner = std::move(spawned);
    runner.abortLaunchFence();
#if !defined(_WIN32)
    const pid_t pid = static_cast<pid_t>(runner.pid);
    if (pid > 0) {
        int waitStatus = 0;
        const auto killAt = std::chrono::steady_clock::now() + std::chrono::milliseconds(50);
        for (;;) {
            const pid_t r = ::waitpid(pid, &waitStatus, WNOHANG);
            if (r == pid || (r < 0 && errno != EINTR)) break;
            if (std::chrono::steady_clock::now() >= killAt) {
                if (::kill(-pid, SIGKILL) != 0) (void)::kill(pid, SIGKILL);
                (void)::waitpid(pid, &waitStatus, 0);
                break;
            }
            std::this_thread::sleep_for(std::chrono::milliseconds(2));
        }
    }
#else
    if (runner.processHandle != nullptr) {
        (void)TerminateProcess(runner.processHandle, 1);
        (void)WaitForSingleObject(runner.processHandle, 50);
    }
#endif
    runner.close();
}

std::size_t computeEffectiveMaxConcurrentJobs(const SchedulerService::Options& opts) noexcept {
    if (opts.jobRunner) {
        return opts.maxConcurrentJobs > 0 ? opts.maxConcurrentJobs : 32U;
    }
    std::size_t fdCap = 32U;
#if !defined(_WIN32)
    rlimit rl{};
    if (::getrlimit(RLIMIT_NOFILE, &rl) == 0 && rl.rlim_cur != RLIM_INFINITY) {
        const std::uint64_t soft = static_cast<std::uint64_t>(rl.rlim_cur);
        // Reserve ~96 FDs for scheduler, daemon client pool, pipes, and OS handles; budget ~6 FDs/job.
        fdCap = soft > 96U ? static_cast<std::size_t>((soft - 96U) / 6U) : 4U;
    }
#endif
    if (opts.maxConcurrentJobs > 0) {
        return std::min(opts.maxConcurrentJobs, std::max<std::size_t>(1U, fdCap));
    }
    return std::clamp<std::size_t>(fdCap, 4U, 32U);
}

} // namespace

// Thread-safe: `queueMutex` guards task/settlement queues, notify coalescing, and shutdown
// lifecycle (`acceptingNewWork`, `shutdownFencePosted`, `shutdownFenceReached`, `workerExiting`,
// `workerExited`, `workerJoining`, `workerJoined`, `abandonOnExit`, `workerThread`);
// `jobsMutex` guards `jobs`, `joiningJobThreads`, and `launchClosed`.
// Opening-thread initialization vs steady-state access (Rule 9, ASTRA-R4-CORE-22):
// - Before `workerThread` is created in `SchedulerService::open()`, the opening thread accesses
//   `store` and `options.clientForUser` (via `tryStoreFor`) synchronously for
//   `reconcileInterruptedJobs()` and the initial `hasAnyEnabledTriggers()` probe.
// - Once `workerThread` starts, `store`, `watches`, `scheduleTimingCache`, `scheduleNodeCache`,
//   `regStates`, `inflightInputs`, `queuedFireWaiters`, and `lastDispatchedRegId` are accessed
//   exclusively on `workerThread`.
// - If `shutdown()` times out before `~SchedulerService()`, `abandonOnExit` relies on job
//   settlements decrementing `activeJobCount` to 0 after `shutdownFenceReached`; `~Impl()` retains
//   a safety-net detach fallback for any remaining joinable thread handles.
struct SchedulerService::Impl : std::enable_shared_from_this<SchedulerService::Impl> {
    using Clock = std::chrono::steady_clock;

    // Value handoff item queued under `queueMutex` and executed on `workerThread`.
    struct QueuedTask {
        std::function<void()> run;
        std::function<void()> onShutdown;
    };

    enum class ScheduleNodeClassification : std::uint8_t {
        Unknown,
        OrdinarySchedule,
        Email,
    };

    Options options;
    // Shared with callers/ClientPool and declared before `store` so `store` never outlives the
    // primary daemon Client even if shutdown times out while `workerThread` is still unwinding
    // (Rule 1, ASTRA-R3-CORE-5).
    std::shared_ptr<Client> primaryClient;
    triggers::TimeZoneCache tzCache;
    SchedulerStore store;
    std::size_t maxConcurrentJobs = 32;

    std::mutex queueMutex;
    std::condition_variable queueCv;
    std::condition_variable workerExitedCv;
    std::deque<QueuedTask> tasks;                     // guarded by queueMutex
    std::deque<std::function<void()>> settlementTasks; // guarded by queueMutex; drained during shutdown
    std::optional<Clock::time_point> pendingNotifySweepAt; // guarded by queueMutex (SCH-PERF-1 coalescing)
    std::uint64_t notifyDeadlineGeneration = 0;       // guarded by queueMutex (ASTRA-R3-CORE-9)
    bool acceptingNewWork = true;                     // guarded by queueMutex
    bool shutdownFencePosted = false;                 // guarded by queueMutex (ASTRA-R3-CORE-5)
    bool shutdownFenceReached = false;                // guarded by queueMutex (ASTRA-R3-CORE-5)
    bool workerExiting = false;                       // guarded by queueMutex
    bool workerExited = false;                        // guarded by queueMutex
    bool workerJoining = false;                       // guarded by queueMutex (ASTRA-R3-CORE-6)
    bool workerJoined = false;                        // guarded by queueMutex (ASTRA-R3-CORE-6)
    bool abandonOnExit = false;                       // guarded by queueMutex (ASTRA-R3-CORE-5)

    std::atomic<bool> stopRequested{false};
    std::atomic<bool> hasEnabledTriggers{false};
    // False while startup availability has not yet been established; treated as active until
    // a probe or sweep succeeds so transient startup errors never cause premature idle_exit
    // (ASTRA-R4-CORE-1).
    std::atomic<bool> availabilityKnown{false};
    std::atomic<int> activeJobCount{0};
    std::atomic<bool> lastReportedActive{false};

    // Worker-thread-only file-watch debounce entry.
    struct PendingFileEvent {
        std::string eventType;
        bool isDir = false;
        std::int64_t mtimeMs = 0;
        std::uintmax_t size = 0;
        std::int64_t lastSeenMs = 0;
        bool retryImmediate = false;
        std::string inputId;
    };
    // Worker-thread-only file-watch state per enabled registration.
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
        // Unique per watch lifetime so recreated live watches never collide with prior
        // persistent input_ids even after an unclean crash (ASTRA-R4-CORE-10).
        std::string sessionId = transport::randomHex32();
        // Durable monotonic generation persisted with catch-up watch cursors (ASTRA-R4-CORE-10).
        std::uint64_t changeSeq = 0;
        std::unordered_map<std::string, ScannedEntry> snapshot;
        std::unordered_map<std::string, PendingFileEvent> pending;
    };
    std::unordered_map<std::string, WatchedRegistration> watches;

    // Worker-thread-only schedule timing & schedule node-type caches (SCH-PERF-1, SCH-PERF-2).
    struct CachedScheduleTiming {
        std::string updatedAt;
        std::string createdAt;
        std::optional<std::string> cursor;
        std::optional<std::string> lastFiredAt;
        Json configJson;
        std::optional<triggers::ScheduleTiming> timing;
    };
    std::unordered_map<std::string, CachedScheduleTiming> scheduleTimingCache;

    // Worker-thread-only schedule node classification cache entry (cached only on recognized types).
    struct CachedScheduleNode {
        std::string updatedAt;
        ScheduleNodeClassification classification = ScheduleNodeClassification::Unknown;
    };
    std::unordered_map<std::string, CachedScheduleNode> scheduleNodeCache;

    // Worker-thread-only per-registration in-flight job counter.
    struct RegistrationRunState {
        int running = 0;
    };
    std::unordered_map<std::string, RegistrationRunState> regStates;
    std::unordered_set<std::string> inflightInputs;
    std::string lastDispatchedRegId; // worker-thread-only round-robin dispatch cursor (ASTRA-R3-CORE-3)

    // Worker-thread-only queued manual-fire RPC waiter.
    struct QueuedFireWaiter {
        std::string registrationId;
        std::string inputRowId;
        std::string userId;
        std::function<void(TriggerRpcOutcome)> done;
    };
    std::unordered_map<std::string, QueuedFireWaiter> queuedFireWaiters;

    // Guarded by `jobsMutex`; atomic flags are shared with the owning job thread (Rule 1).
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
    std::size_t joiningJobThreads = 0; // guarded by jobsMutex (ASTRA-R3-CORE-6)
    bool launchClosed = false;         // guarded by jobsMutex (ASTRA-R4-CORE-3)

    std::thread workerThread; // guarded by queueMutex during shutdown join election

    explicit Impl(Options opts)
        : options(std::move(opts)),
          primaryClient(options.client),
          store(*primaryClient, &tzCache),
          maxConcurrentJobs(computeEffectiveMaxConcurrentJobs(options)) {}

    ~Impl() {
        // Safety net if a timed-out shutdown left stuck threads: detach rather than std::terminate().
        // Job threads hold only weak_ptr<Impl> and shared_ptr atomic flags; workerThread may
        // run this destructor on itself only after an abandoned timed-out shutdown exits.
        if (workerThread.joinable()) {
            workerThread.detach();
        }
        const std::lock_guard lock(jobsMutex);
        for (auto& job : jobs) {
            if (job && job->thread.joinable()) {
                job->thread.detach();
            }
        }
        jobs.clear();
    }

    bool isStopping() const noexcept {
        return stopRequested.load(std::memory_order_acquire);
    }

    std::int64_t nowMs() const {
        return options.nowMs ? options.nowMs() : nowEpochMs();
    }

    bool computeActive() const noexcept {
        return !availabilityKnown.load(std::memory_order_acquire) ||
               hasEnabledTriggers.load(std::memory_order_relaxed) ||
               activeJobCount.load(std::memory_order_relaxed) > 0;
    }

    void notifyActiveChangedIfNeeded() {
        const bool active = computeActive();
        const bool prev = lastReportedActive.exchange(active, std::memory_order_relaxed);
        if (prev != active && options.onActiveChanged) {
            options.onActiveChanged(active);
        }
    }

    // SCH-LOCK-3: returns false when shutting down and invokes onShutdown immediately
    // so callers never hang or leak inFlightRpcs.
    bool postTask(std::function<void()> task, std::function<void()> onShutdown = {}) {
        {
            const std::lock_guard lock(queueMutex);
            if (!acceptingNewWork) {
                // Unlock before running onShutdown callback.
            } else {
                tasks.push_back(QueuedTask{std::move(task), std::move(onShutdown)});
                queueCv.notify_one();
                return true;
            }
        }
        if (onShutdown) onShutdown();
        return false;
    }

    // Accepts job settlement tasks and shutdown barriers until workerExiting is set (SCH-LOCK-3).
    bool postSettlement(std::function<void()> task) {
        {
            const std::lock_guard lock(queueMutex);
            if (workerExiting) return false;
            settlementTasks.push_back(std::move(task));
        }
        queueCv.notify_one();
        return true;
    }

    // Worker-thread-only per-call store binding keeping the daemon Client alive via shared_ptr.
    struct ScopedStore {
        // Shared with ClientPool or Impl::primaryClient so the Client outlives this store (Rule 1).
        std::shared_ptr<Client> owned;
        SchedulerStore store;
        ScopedStore(std::shared_ptr<Client> client, triggers::TimeZoneCache* cache)
            : owned(std::move(client)), store(*owned, cache) {}
    };

    std::optional<ScopedStore> tryStoreFor(const std::string& userId) {
        if (!options.clientForUser || userId.empty()) {
            return ScopedStore(primaryClient, &tzCache);
        }
        auto client = options.clientForUser(userId);
        if (!client) return std::nullopt;
        return ScopedStore(std::move(client), &tzCache);
    }

    ScopedStore requireStoreFor(const std::string& userId) {
        auto scoped = tryStoreFor(userId);
        if (!scoped) {
            throw Refusal(wire::WireError::make(ErrorCode::Internal, "failed to open daemon client for user " + userId));
        }
        return std::move(*scoped);
    }

    Result<bool> hasAnyEnabledTriggers() {
#if defined(NODETOOL_DAEMON_TEST_HOOKS)
        if (options.startupAvailabilityProbeFailuresForTest) {
            int remaining = options.startupAvailabilityProbeFailuresForTest->load(std::memory_order_acquire);
            while (remaining > 0) {
                if (options.startupAvailabilityProbeFailuresForTest->compare_exchange_weak(
                        remaining, remaining - 1, std::memory_order_acq_rel, std::memory_order_acquire)) {
                    return Error{Errc::Busy, "injected startup availability probe failure", {}};
                }
            }
        }
#endif
        if (options.clientForUser) {
            return store.hasAnyOwnerEnabledTriggers();
        }
        return store.hasEnabledTriggers();
    }

    Result<std::vector<TriggerRegistrationRow>> listAllOwnersEnabled(const std::optional<std::string>& kindFilter = std::nullopt) {
        if (!options.clientForUser) {
            return kindFilter ? store.listEnabledByKind(*kindFilter) : store.listAllEnabled();
        }
        // SCH-PERF-1 / SCH-PERF-5: single SQL query across all owners avoids N per-owner round trips.
        auto sqlRes = store.listAllOwnersEnabledSql(kindFilter);
        if (sqlRes) return sqlRes;
        if (sqlRes.error().code != Errc::Unsupported) {
            return sqlRes.error();
        }
        auto owners = store.listActiveTriggerOwners();
        if (!owners) return owners.error();
        std::vector<TriggerRegistrationRow> out;
        for (const auto& owner : owners.value()) {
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
                // SCH-LOCK-8: when holding exclusive scheduler.lock, only skip our own PID so
                // OS PID reuse by an unrelated process cannot permanently skip orphan reconciliation.
                if (schedPid == selfPid) continue;
                if (!options.ownsExclusiveLock && isProcessAlive(schedPid)) continue;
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
        // SCH-LOCK-10 & ASTRA-R4-CORE-1: preserve previous/unknown state on transient error so a
        // daemon timeout or SQL error never causes a false active=false -> idle_exit.
        if (auto enabled = hasAnyEnabledTriggers()) {
            hasEnabledTriggers.store(enabled.value(), std::memory_order_relaxed);
            availabilityKnown.store(true, std::memory_order_release);
            notifyActiveChangedIfNeeded();
        }
    }

    void settleQueuedWaitersForRegistration(const std::string& regId, const wire::WireError& err,
                                            bool markProcessed, const std::string& exceptInputId = {}) {
        const std::string stamp = triggers::isoFromMs(nowMs());
        std::vector<QueuedFireWaiter> drained;
        for (auto it = queuedFireWaiters.begin(); it != queuedFireWaiters.end();) {
            if (it->second.registrationId == regId && it->first != exceptInputId) {
                drained.push_back(std::move(it->second));
                it = queuedFireWaiters.erase(it);
            } else {
                ++it;
            }
        }
        for (auto& waiter : drained) {
            if (markProcessed && !waiter.inputRowId.empty()) {
                if (auto scoped = tryStoreFor(waiter.userId)) {
                    (void)scoped->store.markInputProcessed(waiter.inputRowId, stamp);
                }
            }
            if (waiter.done) {
                TriggerRpcOutcome outcome;
                outcome.error = err;
                outcome.active = computeActive();
                waiter.done(std::move(outcome));
            }
        }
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

    void reapFinishedJobsOnWorker() {
        std::vector<std::unique_ptr<ActiveJob>> finishedJobs;
        {
            const std::lock_guard lock(jobsMutex);
            finishedJobs = takeFinishedJobsLocked();
            joiningJobThreads += finishedJobs.size();
        }
        joinJobs(finishedJobs);
        if (!finishedJobs.empty()) {
            {
                const std::lock_guard lock(jobsMutex);
                joiningJobThreads -= finishedJobs.size();
            }
            jobsCv.notify_all();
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

    static std::string serializeWatchCursor(const WatchedRegistration& watched) {
        Json entries = Json::object();
        Json sizes = Json::object();
        for (const auto& [path, info] : watched.snapshot) {
            entries[path] = info.mtimeMs;
            if (info.hasSize && !info.isDir) {
                sizes[path] = info.size;
            }
        }
        Json snapshotJson{
            {"entries", std::move(entries)},
            {"sizes", std::move(sizes)},
            {"change_seq", watched.changeSeq},
        };
        return snapshotJson.dump();
    }

    void persistWatchCursor(const std::string& registrationId, const WatchedRegistration& watched) {
        if (!watched.catchUp) return;
        auto scoped = tryStoreFor(watched.userId);
        if (!scoped) return;
        (void)scoped->store.updateRegistrationColumns(registrationId, Json{{"cursor", serializeWatchCursor(watched)}});
    }

    const std::optional<triggers::ScheduleTiming>& cachedScheduleTiming(const TriggerRegistrationRow& reg) {
        auto it = scheduleTimingCache.find(reg.id);
        if (it != scheduleTimingCache.end() &&
            it->second.updatedAt == reg.updatedAt &&
            it->second.createdAt == reg.createdAt &&
            it->second.cursor == reg.cursor &&
            it->second.lastFiredAt == reg.lastFiredAt &&
            it->second.configJson == reg.configJson) {
            return it->second.timing;
        }
        CachedScheduleTiming entry;
        entry.updatedAt = reg.updatedAt;
        entry.createdAt = reg.createdAt;
        entry.cursor = reg.cursor;
        entry.lastFiredAt = reg.lastFiredAt;
        entry.configJson = reg.configJson;
        entry.timing = triggers::computeScheduleTiming(reg.toTimingInput(), &tzCache);
        auto [inserted, _] = scheduleTimingCache.insert_or_assign(reg.id, std::move(entry));
        return inserted->second.timing;
    }

    ScheduleNodeClassification classifyScheduleRegistration(SchedulerStore& ownerStore, const TriggerRegistrationRow& reg) {
        const auto it = scheduleNodeCache.find(reg.id);
        if (it != scheduleNodeCache.end() && it->second.updatedAt == reg.updatedAt) {
            return it->second.classification;
        }
        // ASTRA-R3-CORE-12 & ASTRA-R4-CORE-11: explicitly recognize only known schedule node types
        // eligible for ordinary ticks (ScheduleTrigger, IntervalTrigger) and EmailTrigger; treat
        // failed lookups, missing nodes, empty types, and unrecognized types as Unknown (uncached).
        const auto wfRes = ownerStore.loadWorkflowResult(reg.userId, reg.workflowId);
        if (!wfRes || !wfRes.value().has_value()) {
            return ScheduleNodeClassification::Unknown;
        }
        const auto nodeType = findNodeTypeInGraph(wfRes.value()->graphJson, reg.nodeId);
        if (!nodeType || nodeType->empty()) {
            return ScheduleNodeClassification::Unknown;
        }
        ScheduleNodeClassification classification = ScheduleNodeClassification::Unknown;
        if (*nodeType == kEmailTriggerNodeType) {
            classification = ScheduleNodeClassification::Email;
        } else if (*nodeType == kCronTriggerNodeType || *nodeType == kIntervalTriggerNodeType) {
            classification = ScheduleNodeClassification::OrdinarySchedule;
        } else {
            return ScheduleNodeClassification::Unknown;
        }
        scheduleNodeCache.insert_or_assign(reg.id, CachedScheduleNode{reg.updatedAt, classification});
        return classification;
    }

    void runScheduleSweep(std::vector<TriggerRegistrationRow>& allRegs) {
        const std::int64_t currentMs = nowMs();
        std::unordered_set<std::string> activeScheduleIds;
        for (const auto& reg : allRegs) {
            if (reg.kind == "schedule") activeScheduleIds.insert(reg.id);
        }
        for (auto it = scheduleTimingCache.begin(); it != scheduleTimingCache.end();) {
            if (!activeScheduleIds.contains(it->first)) it = scheduleTimingCache.erase(it);
            else ++it;
        }
        for (auto it = scheduleNodeCache.begin(); it != scheduleNodeCache.end();) {
            if (!activeScheduleIds.contains(it->first)) it = scheduleNodeCache.erase(it);
            else ++it;
        }

        for (auto& reg : allRegs) {
            if (isStopping()) return;
            if (reg.kind != "schedule") continue;

            // ASTRA-R4-CORE-2: if a cron schedule's persisted anchor cursor could not be loaded,
            // defer schedule evaluation rather than interpreting the omitted cursor as absent.
            if (reg.cursorUnavailable && triggers::scheduleCronSettings(reg.toTimingInput()).has_value()) {
                if (auto scoped = tryStoreFor(reg.userId)) {
                    (void)scoped->store.updateRegistrationColumns(
                        reg.id, Json{{"last_error", "Schedule cursor exceeds daemon payload limit; schedule deferred"}});
                }
                continue;
            }

            // SCH-PERF-1 & SCH-PERF-2: evaluate cached nextFireAtMs BEFORE calling loadWorkflow()
            // so idle schedule triggers incur 0 workflow downloads and 0 cron reparsing.
            const auto& timing = cachedScheduleTiming(reg);
            if (!timing) continue;
            if (currentMs < timing->nextFireAtMs) continue;

            auto scoped = tryStoreFor(reg.userId);
            if (!scoped) continue;
            if (classifyScheduleRegistration(scoped->store, reg) != ScheduleNodeClassification::OrdinarySchedule) continue;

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
            reg.lastFiredAt = stamp;
            scheduleTimingCache.erase(reg.id);
        }
    }

    void sweepOneFileWatchRegistration(TriggerRegistrationRow& reg, std::int64_t currentMs, std::size_t snapshotCap,
                                       const std::string& truncationError) {
        if (isStopping()) return;
        auto scoped = tryStoreFor(reg.userId);
        if (!scoped) return;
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

        const auto stopCheck = [&stop = stopRequested]() noexcept { return stop.load(std::memory_order_acquire); };
        ScanResult scan = scanWatchDirectory(watchPath, recursive, patterns, ignorePatterns, snapshotCap, stopCheck);
        if (isStopping()) return;
        if (scan.error) {
            (void)ownerStore.updateRegistrationColumns(reg.id, Json{{"last_error", *scan.error}});
            return;
        }

        const std::string stamp = triggers::isoFromMs(currentMs);
        const bool suppressDeletes = scan.truncated || scan.incomplete;

        if (existingIt == watches.end()) {
            // ASTRA-R4-CORE-2: never interpret an omitted oversized cursor as an absent baseline
            // for catch-up file watches; defer initialization and preserve the stored cursor.
            if (catchUp && reg.cursorUnavailable) {
                (void)ownerStore.updateRegistrationColumns(
                    reg.id, Json{{"last_error", "File watch cursor exceeds daemon payload limit; catch-up deferred"}});
                return;
            }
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

            bool anyDelivered = false;
            bool anyDeliveryFailed = false;
            std::string lastDeliveryError;
            bool usedCatchUp = false;
            if (catchUp && reg.cursor && !reg.cursor->empty()) {
                const Json prevJson = Json::parse(*reg.cursor, nullptr, false);
                if (prevJson.is_object() && prevJson.contains("entries") && prevJson["entries"].is_object()) {
                    usedCatchUp = true;
                    // ASTRA-R4-CORE-10: load durable change generation from the cursor so catch-up
                    // and subsequent live transitions never collide with earlier input_ids after restart.
                    std::uint64_t baseChangeSeq = 0;
                    if (prevJson.contains("change_seq") && prevJson["change_seq"].is_number_unsigned()) {
                        baseChangeSeq = prevJson["change_seq"].get<std::uint64_t>();
                    }
                    state.changeSeq = baseChangeSeq;
                    const auto& prevEntries = prevJson["entries"];
                    const Json* prevSizes =
                        (prevJson.contains("sizes") && prevJson["sizes"].is_object()) ? &prevJson["sizes"] : nullptr;

                    // Worker-thread-only catch-up batch item.
                    struct CatchUpEvent {
                        std::string pathStr;
                        std::string eventType;
                        bool isDir = false;
                        ScannedEntry nextEntry;
                        std::optional<ScannedEntry> fallbackEntry;
                        std::string inputId;
                    };
                    std::vector<CatchUpEvent> toDeliver;
                    std::vector<BatchDeliverInputItem> batchItems;

                    for (const auto& [pathStr, cur] : scan.entries) {
                        const auto pit = prevEntries.find(pathStr);
                        std::optional<std::uintmax_t> prevSize;
                        if (prevSizes != nullptr) {
                            if (const auto sit = prevSizes->find(pathStr); sit != prevSizes->end() && sit->is_number_unsigned()) {
                                prevSize = sit->get<std::uintmax_t>();
                            }
                        }
                        if (pit == prevEntries.end() || !pit->is_number()) {
                            if (eventsSet.count("created") > 0) {
                                const std::string inputId = reg.id + ":catchup:" + std::to_string(baseChangeSeq) +
                                                            ":created:" + pathStr + ":" +
                                                            std::to_string(cur.mtimeMs) + ":" + std::to_string(cur.size);
                                batchItems.push_back(BatchDeliverInputItem{
                                    inputId,
                                    Json{{"event", "created"}, {"path", pathStr}, {"dest_path", ""}, {"is_directory", cur.isDir}, {"timestamp", stamp}},
                                });
                                toDeliver.push_back(CatchUpEvent{pathStr, "created", cur.isDir, cur, std::nullopt, inputId});
                            } else {
                                state.snapshot[pathStr] = cur;
                            }
                        } else if (!cur.isDir &&
                                   (pit->get<std::int64_t>() != cur.mtimeMs ||
                                    (prevSize.has_value() && *prevSize != cur.size))) {
                            if (eventsSet.count("modified") > 0) {
                                const std::string inputId = reg.id + ":catchup:" + std::to_string(baseChangeSeq) +
                                                            ":modified:" + pathStr + ":" +
                                                            std::to_string(cur.mtimeMs) + ":" + std::to_string(cur.size);
                                batchItems.push_back(BatchDeliverInputItem{
                                    inputId,
                                    Json{{"event", "modified"}, {"path", pathStr}, {"dest_path", ""}, {"is_directory", false}, {"timestamp", stamp}},
                                });
                                toDeliver.push_back(CatchUpEvent{
                                    pathStr, "modified", false, cur,
                                    ScannedEntry{pit->get<std::int64_t>(), prevSize.value_or(0), false, prevSize.has_value()}, inputId});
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
                        std::optional<std::uintmax_t> prevSize;
                        if (prevSizes != nullptr) {
                            if (const auto sit = prevSizes->find(pathStr); sit != prevSizes->end() && sit->is_number_unsigned()) {
                                prevSize = sit->get<std::uintmax_t>();
                            }
                        }
                        if (suppressDeletes || isPathInaccessible(scan, pathStr)) {
                            // FS-6 / SCH-LOCK-4 / ASTRA-R3-CORE-10: suppress deletion detection and
                            // preserve unvisited or inaccessible cursor entries.
                            state.snapshot[pathStr] = ScannedEntry{prevMtime, prevSize.value_or(0), false, prevSize.has_value()};
                            continue;
                        }
                        if (eventsSet.count("deleted") > 0) {
                            const std::string inputId = reg.id + ":catchup:" + std::to_string(baseChangeSeq) +
                                                        ":deleted:" + pathStr;
                            batchItems.push_back(BatchDeliverInputItem{
                                inputId,
                                Json{{"event", "deleted"}, {"path", pathStr}, {"dest_path", ""}, {"is_directory", false}, {"timestamp", stamp}},
                            });
                            toDeliver.push_back(CatchUpEvent{
                                pathStr, "deleted", false, ScannedEntry{currentMs, 0, false, true},
                                ScannedEntry{prevMtime, 0, false, false}, inputId});
                        }
                    }

                    if (!batchItems.empty()) {
                        const auto outcomes = ownerStore.deliverTriggerInputsBatch(reg.workflowId, reg.nodeId, batchItems, currentMs);
                        for (std::size_t i = 0; i < toDeliver.size(); ++i) {
                            const auto& ev = toDeliver[i];
                            const bool ok = i < outcomes.size() && outcomes[i].status != DeliverInputStatus::Failed;
                            if (ok) {
                                anyDelivered = true;
                                if (ev.eventType != "deleted") state.snapshot[ev.pathStr] = ev.nextEntry;
                            } else {
                                anyDeliveryFailed = true;
                                if (i < outcomes.size() && outcomes[i].error && !outcomes[i].error->empty()) {
                                    lastDeliveryError = *outcomes[i].error;
                                }
                                if (ev.fallbackEntry) state.snapshot[ev.pathStr] = *ev.fallbackEntry;
                                state.pending[ev.pathStr] = PendingFileEvent{
                                    ev.eventType, ev.isDir, ev.nextEntry.mtimeMs, ev.nextEntry.size, currentMs, true, ev.inputId};
                            }
                        }
                        if (anyDelivered) {
                            state.changeSeq = baseChangeSeq + 1;
                        }
                    }
                }
            }

            if (!usedCatchUp) {
                state.snapshot = std::move(scan.entries);
            }
            if (anyDelivered || anyDeliveryFailed) {
                Json patch = Json::object();
                if (anyDelivered) {
                    patch["last_fired_at"] = stamp;
                    reg.lastFiredAt = stamp;
                    if (state.catchUp) {
                        patch["cursor"] = serializeWatchCursor(state);
                    }
                }
                if (anyDeliveryFailed) {
                    patch["last_error"] = lastDeliveryError.empty() ? std::string("failed to persist file watch trigger input") : lastDeliveryError;
                } else if (scan.truncated) {
                    patch["last_error"] = truncationError;
                } else {
                    patch["last_error"] = nullptr;
                }
                (void)ownerStore.updateRegistrationColumns(reg.id, patch);
            } else if (scan.truncated) {
                (void)ownerStore.updateRegistrationColumns(reg.id, Json{{"last_error", truncationError}});
            } else if (reg.lastError &&
                       (reg.lastError->starts_with("Watch path") || reg.lastError->starts_with("File watch snapshot truncated"))) {
                (void)ownerStore.updateRegistrationColumns(reg.id, Json{{"last_error", nullptr}});
            }
            watches.emplace(reg.id, std::move(state));
            return;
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

        if (!suppressDeletes) {
            std::vector<std::string> unsubscribedDeleted;
            for (const auto& [pathStr, prev] : state.snapshot) {
                if (scan.entries.find(pathStr) != scan.entries.end()) continue;
                // ASTRA-R3-CORE-10: preserve previous entries underneath inaccessible directories
                // or whose metadata observation failed during this scan.
                if (isPathInaccessible(scan, pathStr)) continue;
                if (state.events.count("deleted") > 0) {
                    queuePending(pathStr, "deleted", prev.isDir, currentMs, 0);
                } else {
                    unsubscribedDeleted.push_back(pathStr);
                }
            }
            for (const auto& pathStr : unsubscribedDeleted) {
                state.snapshot.erase(pathStr);
            }
        }

        // SCH-PERF-3, ASTRA-R3-CORE-11 & ASTRA-R4-CORE-10: batch ready file-watch events into
        // chunked rows.write calls with watch sessionId, durable changeSeq, and observed size
        // (preserved across retries via ev.inputId) so distinct size changes at the same mtime
        // never collide during one watch lifetime OR across restarts.
        std::vector<std::string> readyKeys;
        std::vector<BatchDeliverInputItem> batchItems;
        for (auto& [pathStr, ev] : state.pending) {
            if (ev.retryImmediate || (currentMs - ev.lastSeenMs >= state.debounceMs)) {
                if (ev.inputId.empty()) {
                    const std::uint64_t seq = ++state.changeSeq;
                    if (ev.eventType == "modified" || ev.eventType == "created") {
                        ev.inputId = reg.id + ":fw:" + state.sessionId + ":" + std::to_string(seq) + ":" +
                                     ev.eventType + ":" + pathStr + ":" + std::to_string(ev.mtimeMs) + ":" +
                                     std::to_string(ev.size);
                    } else {
                        ev.inputId = reg.id + ":fw:" + state.sessionId + ":" + std::to_string(seq) + ":" +
                                     ev.eventType + ":" + pathStr + ":" + std::to_string(ev.mtimeMs);
                    }
                }
                const std::string& inputId = ev.inputId;
                readyKeys.push_back(pathStr);
                batchItems.push_back(BatchDeliverInputItem{
                    inputId,
                    Json{{"event", ev.eventType}, {"path", pathStr}, {"dest_path", ""}, {"is_directory", ev.isDir}, {"timestamp", stamp}},
                });
            }
        }

        bool anyDelivered = false;
        bool anyDeliveryFailed = false;
        std::string lastDeliveryError;
        if (!batchItems.empty() && !isStopping()) {
            const auto outcomes = ownerStore.deliverTriggerInputsBatch(reg.workflowId, reg.nodeId, batchItems, currentMs);
            for (std::size_t i = 0; i < readyKeys.size(); ++i) {
                const auto pit = state.pending.find(readyKeys[i]);
                if (pit == state.pending.end()) continue;
                const bool ok = i < outcomes.size() && outcomes[i].status != DeliverInputStatus::Failed;
                if (ok) {
                    anyDelivered = true;
                    if (pit->second.eventType == "deleted") {
                        state.snapshot.erase(pit->first);
                    } else {
                        state.snapshot[pit->first] = ScannedEntry{pit->second.mtimeMs, pit->second.size, pit->second.isDir, true};
                    }
                    state.pending.erase(pit);
                } else {
                    pit->second.retryImmediate = true;
                    anyDeliveryFailed = true;
                    if (i < outcomes.size() && outcomes[i].error && !outcomes[i].error->empty()) {
                        lastDeliveryError = *outcomes[i].error;
                    }
                }
            }
        }

        if (anyDelivered || anyDeliveryFailed) {
            Json patch = Json::object();
            if (anyDelivered) {
                patch["last_fired_at"] = stamp;
                reg.lastFiredAt = stamp;
                if (state.catchUp) {
                    patch["cursor"] = serializeWatchCursor(state);
                }
            }
            if (anyDeliveryFailed) {
                patch["last_error"] = lastDeliveryError.empty() ? std::string("failed to persist file watch trigger input") : lastDeliveryError;
            } else if (scan.truncated) {
                patch["last_error"] = truncationError;
            } else {
                patch["last_error"] = nullptr;
            }
            (void)ownerStore.updateRegistrationColumns(reg.id, patch);
        } else if (scan.truncated) {
            // FS-6: always record truncation error on steady-state sweeps and preserve state.snapshot.
            (void)ownerStore.updateRegistrationColumns(reg.id, Json{{"last_error", truncationError}});
        } else if (!scan.incomplete && reg.lastError &&
                   (reg.lastError->starts_with("Watch path") || reg.lastError->starts_with("File watch snapshot truncated"))) {
            (void)ownerStore.updateRegistrationColumns(reg.id, Json{{"last_error", nullptr}});
        }
    }

    void runFileWatchSweep(std::vector<TriggerRegistrationRow>& allRegs) {
        const std::int64_t currentMs = nowMs();
        const std::size_t snapshotCap = options.fileWatchSnapshotCap > 0 ? options.fileWatchSnapshotCap : kCatchUpSnapshotCap;
        const std::string truncationError = "File watch snapshot truncated at " + std::to_string(snapshotCap) + " entries";

        std::unordered_set<std::string> activeIds;
        for (const auto& reg : allRegs) {
            if (reg.kind == "file_watch") activeIds.insert(reg.id);
        }

        for (auto it = watches.begin(); it != watches.end();) {
            if (activeIds.find(it->first) == activeIds.end()) {
                persistWatchCursor(it->first, it->second);
                it = watches.erase(it);
            } else {
                ++it;
            }
        }

        for (auto& reg : allRegs) {
            if (isStopping()) return;
            if (reg.kind != "file_watch") continue;
            sweepOneFileWatchRegistration(reg, currentMs, snapshotCap, truncationError);
        }
    }

    void runFileWatchBaselineForRegistration(const std::string& regId, const std::string& userId) {
        if (isStopping() || regId.empty()) return;
        auto scoped = tryStoreFor(userId);
        if (!scoped) return;
        auto reg = scoped->store.getRegistration(regId);
        if (!reg || !reg->enabled || reg->kind != "file_watch") return;
        const std::size_t snapshotCap = options.fileWatchSnapshotCap > 0 ? options.fileWatchSnapshotCap : kCatchUpSnapshotCap;
        const std::string truncationError = "File watch snapshot truncated at " + std::to_string(snapshotCap) + " entries";
        sweepOneFileWatchRegistration(*reg, nowMs(), snapshotCap, truncationError);
    }

    void recordJobOutcome(SchedulerStore& ownerStore, const std::string& jobId, const std::string& workflowId, const std::string& regId,
                          const std::string& regKind, const std::string& projectId, const std::string& userId,
                          const TriggerJobResult& result, const std::string& stamp) {
        (void)ownerStore.finishJobRow(jobId, result.status, result.error, stamp);

        // ASTRA-R4-CORE-2: read only settlement columns (omitting cursor/config_json) so
        // oversized registration cursors can never bypass durable run_count/max_runs accounting.
        if (auto reg = ownerStore.getRegistrationForSettlement(regId)) {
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
            if (disabled) {
                // SCH-LOCK-5: auto-disabling a registration must immediately settle its queued fire waiters.
                settleQueuedWaitersForRegistration(
                    reg->id, wire::WireError::make(ErrorCode::Validation, "Trigger disabled: " + *disabled), true);
            }
        }
    }

    // Worker-thread-only result of attempting to dispatch one trigger input.
    struct DispatchAttempt {
        std::optional<std::string> jobId;
        bool deferred = false;
        bool globalCapDeferred = false;
        std::optional<wire::WireError> refusal;
    };

    DispatchAttempt dispatchOneInput(const TriggerRegistrationRow& reg, const TriggerInputRow& input) {
        if (isStopping()) {
            return {{}, false, false, wire::WireError::make(ErrorCode::ShuttingDown, "trigger scheduler is shutting down")};
        }
        if (inflightInputs.count(input.inputId) > 0) return {};

        auto scoped = tryStoreFor(reg.userId);
        if (!scoped) {
            return {{}, false, false, wire::WireError::make(ErrorCode::Internal, "failed to open daemon client for user " + reg.userId)};
        }
        auto& ownerStore = scoped->store;

        const std::int64_t currentMs = nowMs();
        const std::string stamp = triggers::isoFromMs(currentMs);

        // ASTRA-R4-CORE-7: explicitly resolve an input whose payload_json alone exceeded the
        // daemon's maxPayloadBytes so younger valid inputs for this trigger are never blocked.
        if (input.payloadTooLarge) {
            const std::string err = "Trigger input payload exceeds daemon payload limit";
            (void)ownerStore.markInputProcessed(input.id, stamp);
            (void)ownerStore.updateRegistrationColumns(reg.id, Json{{"last_error", err}});
            return {{}, false, false, wire::WireError::make(ErrorCode::TooLarge, err)};
        }

        const auto bounds = checkTriggerBounds(reg, currentMs);
        if (!bounds.allowed) {
            const std::string reason = bounds.reason.value_or("disabled");
            (void)ownerStore.updateRegistrationColumns(reg.id, Json{{"enabled", 0}, {"disabled_reason", reason}});
            (void)ownerStore.markInputProcessed(input.id, stamp);
            const auto err = wire::WireError::make(ErrorCode::Validation, "Trigger disabled: " + reason);
            settleQueuedWaitersForRegistration(reg.id, err, true, input.inputId);
            refreshEnabledFlag();
            return {{}, false, false, err};
        }

        const std::string policy = readConcurrencyPolicy(reg.configJson);
        auto& rState = regStates[reg.id];
        if (rState.running > 0) {
            if (policy == "skip") {
                (void)ownerStore.markInputProcessed(input.id, stamp);
                return {{}, false, false, wire::WireError::make(ErrorCode::Conflict, "Trigger skipped while another run is active")};
            }
            if (policy == "queue") {
                return {{}, true, false, std::nullopt};
            }
        }

        // SCH-LOCK-7 & ASTRA-R3-CORE-7: running parallel jobs reserve remaining max_runs slots
        // without permanently disabling the trigger before those runs actually succeed. Defer
        // additional inputs until in-flight runs settle; if a run succeeds and exhausts max_runs,
        // settleTriggerOutcome disables the trigger and settles queued waiters, while if a run
        // fails, its reservation is released and deferred inputs can proceed.
        if (reg.maxRuns && *reg.maxRuns > 0 && reg.runCount + rState.running >= *reg.maxRuns) {
            return {{}, true, false, std::nullopt};
        }

        // SCH-LOCK-6: enforce global concurrency cap to prevent EMFILE FD exhaustion under burst fan-out.
        if (activeJobCount.load(std::memory_order_relaxed) >= static_cast<int>(maxConcurrentJobs)) {
            return {{}, true, true, std::nullopt};
        }

        const auto wf = ownerStore.loadWorkflow(reg.userId, reg.workflowId);
        if (!wf) {
            (void)ownerStore.updateRegistrationColumns(reg.id, Json{{"last_error", "Workflow not found"}});
            return {{}, false, false, wire::WireError::make(ErrorCode::NotFound, "Workflow not found")};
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
        spec.pythonWorkerUrl = options.pythonWorkerUrl;
        spec.pythonWorkerToken = options.pythonWorkerToken;
        spec.pythonWorkerCmd = options.pythonWorkerCmd;
        if (spec.pythonWorkerUrl.empty() || spec.pythonWorkerToken.empty() || spec.pythonWorkerCmd.empty()) {
            // ASTRA-F-CPP-7: fail/defer dispatch explicitly when settings lookup fails
            // rather than falling back to empty worker configuration.
            const Result<PythonWorkerSettings> storedRes = ownerStore.loadPythonWorkerSettings(reg.userId);
            if (!storedRes) {
                const std::string err =
                    "failed to load Python worker settings: " + storedRes.error().message;
                (void)ownerStore.updateRegistrationColumns(reg.id, Json{{"last_error", err}});
                return {{}, false, false, wire::WireError::make(ErrorCode::Internal, err)};
            }
            const PythonWorkerSettings& stored = storedRes.value();
            if (spec.pythonWorkerUrl.empty()) spec.pythonWorkerUrl = stored.url;
            if (spec.pythonWorkerToken.empty()) spec.pythonWorkerToken = stored.token;
            if (spec.pythonWorkerCmd.empty()) spec.pythonWorkerCmd = stored.cmd;
        }

        const std::int64_t selfPid = static_cast<std::int64_t>(transport::selfPid());
        const std::string initialWorkerId = "scheduler:" + std::to_string(selfPid) + ":0";

        // Shared between ActiveJob and its runner thread so cancellation is lock-free (Rule 1).
        auto cancelFlag = std::make_shared<std::atomic<bool>>(false);
        // Unique handoff payload transferred from workerThread to the job thread (Rules 1, 10).
        struct JobThreadPayload {
            TriggerJobSpec spec;
            JobRunnerFn injectedRunner;
            std::optional<SpawnedRunner> spawnedRunner;
            std::string regId;
            std::string regKind;
            std::string inputId;
            std::string wfProjectId;
            std::string userId;
#if defined(NODETOOL_DAEMON_TEST_HOOKS)
            std::function<void()> onBeforeParseHook;
            std::function<void()> onAfterPostSettlementHook;
#endif
        };
        auto payload = std::make_unique<JobThreadPayload>();
        payload->spec = std::move(spec);
        payload->injectedRunner = options.jobRunner;
        payload->regId = reg.id;
        payload->regKind = reg.kind;
        payload->inputId = input.inputId;
        payload->wfProjectId = wf->projectId;
        payload->userId = reg.userId;
#if defined(NODETOOL_DAEMON_TEST_HOOKS)
        payload->onBeforeParseHook = options.onBeforeParseSubprocessResultForTest;
        payload->onAfterPostSettlementHook = options.onAfterPostSettlementBeforeFinishedForTest;
#endif
        auto activeJob = std::make_unique<ActiveJob>();
        activeJob->jobId = jobId;
        activeJob->cancelFlag = cancelFlag;
        auto finishedFlag = activeJob->finished;

        if (!payload->injectedRunner) {
            // Create the job as "scheduled" BEFORE launching the runner and BEFORE marking the
            // trigger_input processed so a crash in this window never silently drops the input.
            if (!ownerStore.createJobRow(jobId, reg.userId, wf->id, wf->projectId, wf->name, wf->graphJson, params, stamp, "scheduled",
                                         initialWorkerId)) {
                const std::string err = "failed to create job row";
                (void)ownerStore.updateRegistrationColumns(reg.id, Json{{"last_error", err}});
                return {{}, false, false, wire::WireError::make(ErrorCode::Internal, err)};
            }

            SpawnRunnerResult spawned = spawnGraphRunnerSubprocess(payload->spec);
            if (!spawned.runner) {
                (void)ownerStore.markInputProcessed(input.id, stamp);
                std::string spawnErr = spawned.error.value_or("failed to start nodetool-graph-runner");
                spawnErr = redactSecret(std::move(spawnErr), payload->spec.pythonWorkerToken);
                const TriggerJobResult failRes{"failed", std::move(spawnErr)};
                recordJobOutcome(ownerStore, jobId, wf->id, reg.id, reg.kind, wf->projectId, reg.userId, failRes, stamp);
                refreshEnabledFlag();
                return DispatchAttempt{jobId, false, false, std::nullopt};
            }

            const std::int64_t spawnedPid = spawned.runner->pid;
            const std::string runningWorkerId =
                "scheduler:" + std::to_string(selfPid) + ":" + std::to_string(spawnedPid);
            if (options.onBeforeCommitLaunchForTest) {
                options.onBeforeCommitLaunchForTest(spawnedPid);
            }
            // ASTRA-R3-CORE-5: never commit or release a launch fence after shutdown begins.
            if (isStopping()) {
                reapAbortedFencedRunner(std::move(*spawned.runner));
                (void)ownerStore.finishJobRow(jobId, "cancelled", std::string("Cancelled by trigger scheduler shutdown"), stamp);
                return {{}, false, false, wire::WireError::make(ErrorCode::ShuttingDown, "trigger scheduler is shutting down")};
            }
            // W2-2, F1, FS-3 & FS-4: persist runner PID, claim trigger_input BEFORE releasing the launch
            // fence, verify releaseLaunchFence() succeeds, and release the claim if fence release fails.
            const bool markedRunning = ownerStore.markJobRunning(jobId, runningWorkerId, stamp);
            if (!markedRunning) {
                reapAbortedFencedRunner(std::move(*spawned.runner));
                (void)ownerStore.finishJobRow(jobId, "failed", std::string("failed to mark job running"), stamp);
                return {{}, false, false, wire::WireError::make(ErrorCode::Internal, "failed to mark job running")};
            }
            if (options.onBeforeReleaseFenceForTest) {
                options.onBeforeReleaseFenceForTest(spawnedPid);
            }
            if (isStopping()) {
                reapAbortedFencedRunner(std::move(*spawned.runner));
                (void)ownerStore.finishJobRow(jobId, "cancelled", std::string("Cancelled by trigger scheduler shutdown"), stamp);
                return {{}, false, false, wire::WireError::make(ErrorCode::ShuttingDown, "trigger scheduler is shutting down")};
            }
            if (!ownerStore.claimInputForLaunch(input.id, jobId, stamp)) {
                reapAbortedFencedRunner(std::move(*spawned.runner));
                const std::string err = "failed to claim trigger input before launch";
                (void)ownerStore.finishJobRow(jobId, "failed", err, stamp);
                (void)ownerStore.updateRegistrationColumns(reg.id, Json{{"last_error", err}});
                return {{}, false, false, wire::WireError::make(ErrorCode::Internal, err)};
            }
#if defined(NODETOOL_DAEMON_TEST_HOOKS)
            if (options.onBeforeFinalFenceDecisionForTest) {
                options.onBeforeFinalFenceDecisionForTest(spawnedPid);
            }
#endif
            // ASTRA-R4-CORE-3: serialize the final shutdown check, launch-fence release, and
            // cancellation registration under `jobsMutex` so shutdown() either observes launchClosed
            // preventing fence release, or observes `activeJob->cancelFlag` immediately after release.
            bool abortedByShutdown = false;
            bool fenceReleased = false;
            {
                const std::lock_guard lock(jobsMutex);
                if (launchClosed || isStopping()) {
                    abortedByShutdown = true;
                } else {
                    if (options.forceReleaseFenceFailureForTest) {
                        spawned.runner->abortLaunchFence();
                    }
                    fenceReleased = spawned.runner->releaseLaunchFence();
                    if (fenceReleased) {
                        jobs.push_back(std::move(activeJob));
                    }
                }
            }
            if (abortedByShutdown) {
                reapAbortedFencedRunner(std::move(*spawned.runner));
                (void)ownerStore.releaseInputClaim(input.id, jobId);
                (void)ownerStore.finishJobRow(jobId, "cancelled", std::string("Cancelled by trigger scheduler shutdown"), stamp);
                return {{}, false, false, wire::WireError::make(ErrorCode::ShuttingDown, "trigger scheduler is shutting down")};
            }
            if (!fenceReleased) {
                reapAbortedFencedRunner(std::move(*spawned.runner));
                (void)ownerStore.releaseInputClaim(input.id, jobId);
                const std::string err = "failed to release launch fence";
                (void)ownerStore.finishJobRow(jobId, "failed", err, stamp);
                (void)ownerStore.updateRegistrationColumns(reg.id, Json{{"last_error", err}});
                return {{}, false, false, wire::WireError::make(ErrorCode::Internal, err)};
            }
            if (options.onAfterReleaseFenceForTest) {
                options.onAfterReleaseFenceForTest(spawnedPid);
            }
            (void)ownerStore.finalizeInputClaim(input.id, jobId);
            payload->spawnedRunner = std::move(*spawned.runner);
        } else {
            if (!ownerStore.createJobRow(jobId, reg.userId, wf->id, wf->projectId, wf->name, wf->graphJson, params, stamp, "running",
                                         initialWorkerId)) {
                const std::string err = "failed to create job row";
                (void)ownerStore.updateRegistrationColumns(reg.id, Json{{"last_error", err}});
                return {{}, false, false, wire::WireError::make(ErrorCode::Internal, err)};
            }
            if (!ownerStore.claimInputForLaunch(input.id, jobId, stamp)) {
                const std::string err = "failed to claim trigger input before launch";
                (void)ownerStore.finishJobRow(jobId, "failed", err, stamp);
                (void)ownerStore.updateRegistrationColumns(reg.id, Json{{"last_error", err}});
                return {{}, false, false, wire::WireError::make(ErrorCode::Internal, err)};
            }
            bool abortedByShutdown = false;
            {
                const std::lock_guard lock(jobsMutex);
                if (launchClosed || isStopping()) {
                    abortedByShutdown = true;
                } else {
                    jobs.push_back(std::move(activeJob));
                }
            }
            if (abortedByShutdown) {
                (void)ownerStore.releaseInputClaim(input.id, jobId);
                (void)ownerStore.finishJobRow(jobId, "cancelled", std::string("Cancelled by trigger scheduler shutdown"), stamp);
                return {{}, false, false, wire::WireError::make(ErrorCode::ShuttingDown, "trigger scheduler is shutting down")};
            }
            (void)ownerStore.finalizeInputClaim(input.id, jobId);
        }

        inflightInputs.insert(input.inputId);
        rState.running += 1;
        activeJobCount.fetch_add(1, std::memory_order_acq_rel);
        notifyActiveChangedIfNeeded();

        const std::string regId = reg.id;
        const std::string inputId = input.inputId;
        std::weak_ptr<Impl> weakSelf = shared_from_this();
        std::thread runnerThread;
        try {
            runnerThread = std::thread(
                [](std::weak_ptr<Impl> weakImpl, std::unique_ptr<JobThreadPayload> jobPayload,
                   std::shared_ptr<std::atomic<bool>> cancel, std::shared_ptr<std::atomic<bool>> finished) {
                    TriggerJobResult result;
                    try {
                        if (jobPayload->injectedRunner) {
                            result = jobPayload->injectedRunner(jobPayload->spec, *cancel);
                        } else if (jobPayload->spawnedRunner) {
#if defined(NODETOOL_DAEMON_TEST_HOOKS)
                            result = waitForSpawnedRunner(std::move(*jobPayload->spawnedRunner), *cancel,
                                                          jobPayload->spec.pythonWorkerToken,
                                                          jobPayload->onBeforeParseHook);
#else
                            result = waitForSpawnedRunner(std::move(*jobPayload->spawnedRunner), *cancel,
                                                          jobPayload->spec.pythonWorkerToken);
#endif
                        } else {
                            result = TriggerJobResult{"failed", "missing spawned runner handle"};
                        }
                    } catch (const std::exception& ex) {
                        result = TriggerJobResult{"failed", ex.what()};
                    } catch (...) {
                        result = TriggerJobResult{"failed", "trigger job runner threw an unknown exception"};
                    }
                    // ASTRA-F-CPP-6: redact result.error across EVERY execution branch
                    // (including normally returned failures from injected JobRunnerFn).
                    if (result.error) {
                        *result.error = redactSecret(std::move(*result.error), jobPayload->spec.pythonWorkerToken);
                    }

                    try {
                        if (auto self = weakImpl.lock()) {
                            // SCH-LOCK-3: enqueue settlement BEFORE setting finishedFlag so shutdown()'s
                            // jobsCv wakeup is guaranteed to happen-after settlementTasks has this job's row update.
                            (void)self->postSettlement(
                                [self, jobId = std::move(jobPayload->spec.jobId), wfId = std::move(jobPayload->spec.workflowId),
                                 rId = std::move(jobPayload->regId), rKind = std::move(jobPayload->regKind),
                                 inId = std::move(jobPayload->inputId), projId = std::move(jobPayload->wfProjectId),
                                 uId = std::move(jobPayload->userId), result = std::move(result)]() {
                                    self->settleCompletedJob(jobId, wfId, rId, rKind, inId, projId, uId, result);
                                });
#if defined(NODETOOL_DAEMON_TEST_HOOKS)
                            if (jobPayload->onAfterPostSettlementHook) {
                                jobPayload->onAfterPostSettlementHook();
                            }
#endif
                            {
                                const std::lock_guard lock(self->jobsMutex);
                                finished->store(true, std::memory_order_release);
                            }
                            self->jobsCv.notify_all();
                            // ASTRA-R4-CORE-16: schedule a guaranteed worker reap after finishedFlag
                            // is published so finished job threads never remain unjoined if settlement
                            // ran before finishedFlag became visible.
                            (void)self->postSettlement([weakImpl]() {
                                if (auto target = weakImpl.lock()) {
                                    target->reapFinishedJobsOnWorker();
                                }
                            });
                        } else {
                            finished->store(true, std::memory_order_release);
                        }
                    } catch (...) {
                        finished->store(true, std::memory_order_release);
                    }
                },
                weakSelf, std::move(payload), cancelFlag, finishedFlag);
        } catch (...) {
            {
                const std::lock_guard lock(jobsMutex);
                std::erase_if(jobs, [&](const auto& j) { return j && j->jobId == jobId; });
            }
            jobsCv.notify_all();
            inflightInputs.erase(inputId);
            if (rState.running > 0) rState.running -= 1;
            activeJobCount.fetch_sub(1, std::memory_order_acq_rel);
            notifyActiveChangedIfNeeded();
            if (payload && payload->spawnedRunner) {
                reapAbortedFencedRunner(std::move(*payload->spawnedRunner));
            }
            const std::string err = "failed to spawn runner waiter thread";
            (void)ownerStore.finishJobRow(jobId, "failed", err, stamp);
            (void)ownerStore.updateRegistrationColumns(regId, Json{{"last_error", err}});
            return {{}, false, false, wire::WireError::make(ErrorCode::Internal, err)};
        }

        std::vector<std::unique_ptr<ActiveJob>> finishedJobs;
        {
            const std::lock_guard lock(jobsMutex);
            for (auto& job : jobs) {
                if (job && job->jobId == jobId) {
                    job->thread = std::move(runnerThread);
                    break;
                }
            }
            if (launchClosed || isStopping()) {
                cancelFlag->store(true, std::memory_order_release);
            }
            finishedJobs = takeFinishedJobsLocked();
            joiningJobThreads += finishedJobs.size();
        }
        joinJobs(finishedJobs);
        if (!finishedJobs.empty()) {
            {
                const std::lock_guard lock(jobsMutex);
                joiningJobThreads -= finishedJobs.size();
            }
            jobsCv.notify_all();
        }

        return DispatchAttempt{jobId, false, false, std::nullopt};
    }

    void settleCompletedJob(const std::string& jobId, const std::string& workflowId, const std::string& regId, const std::string& regKind,
                            const std::string& inputId, const std::string& projectId, const std::string& userId,
                            const TriggerJobResult& result) {
        const std::int64_t currentMs = nowMs();
        const std::string stamp = triggers::isoFromMs(currentMs);

        if (auto scoped = tryStoreFor(userId)) {
            if (isStopping() && result.status == "cancelled") {
                // SCH-LOCK-3 & ASTRA-R3-CORE-8: shutdown-induced cancellations settle the job
                // row cleanly without penalizing consecutive_failures, while already-completed
                // (or failed) jobs preserve full trigger accounting (run_count, last_fired_at,
                // max_runs disablement) during shutdown.
                const auto err = !result.error
                    ? std::optional<std::string>("Cancelled by trigger scheduler shutdown")
                    : result.error;
                (void)scoped->store.finishJobRow(jobId, result.status, err, stamp);
            } else {
                recordJobOutcome(scoped->store, jobId, workflowId, regId, regKind, projectId, userId, result, stamp);
            }
        }

        inflightInputs.erase(inputId);
        if (auto it = regStates.find(regId); it != regStates.end() && it->second.running > 0) {
            it->second.running -= 1;
        }
        activeJobCount.fetch_sub(1, std::memory_order_acq_rel);
        if (!isStopping()) {
            refreshEnabledFlag();
        }

        reapFinishedJobsOnWorker();

        if (!isStopping()) {
            if (auto regs = listAllOwnersEnabled()) {
                runDispatchPass(regs.value());
            }
        }
    }

    bool isLocallyDeferred(const TriggerRegistrationRow& reg) const {
        const auto it = regStates.find(reg.id);
        const int running = (it != regStates.end()) ? it->second.running : 0;
        if (running <= 0) return false;
        if (readConcurrencyPolicy(reg.configJson) == "queue") return true;
        if (reg.maxRuns && *reg.maxRuns > 0 && reg.runCount < *reg.maxRuns &&
            reg.runCount + running >= *reg.maxRuns) {
            return true;
        }
        return false;
    }

    void runDispatchPass(const std::vector<TriggerRegistrationRow>& regs) {
        if (isStopping()) return;

        std::unordered_set<std::string> enabledRegIds;
        enabledRegIds.reserve(regs.size());
        for (const auto& reg : regs) enabledRegIds.insert(reg.id);

        // SCH-LOCK-5: settle any queued waiters whose registration is no longer enabled
        // (e.g. stopped, deleted, or auto-disabled externally).
        if (!queuedFireWaiters.empty()) {
            std::vector<std::string> orphanRegIds;
            for (const auto& [inputId, waiter] : queuedFireWaiters) {
                if (!enabledRegIds.contains(waiter.registrationId)) {
                    orphanRegIds.push_back(waiter.registrationId);
                }
            }
            for (const auto& orphanRegId : orphanRegIds) {
                settleQueuedWaitersForRegistration(
                    orphanRegId, wire::WireError::make(ErrorCode::Validation, "Trigger is no longer active"), false);
            }
        }

        if (regs.empty()) return;
        if (activeJobCount.load(std::memory_order_acquire) >= static_cast<int>(maxConcurrentJobs)) return;

        // ASTRA-R3-CORE-3: exclude locally deferred registrations (queued or max_runs-reserved)
        // and select only enabled registrations that actually have unprocessed inputs, using
        // per-registration bounded queries and round-robin rotation so neither stopped backlogs
        // nor high-volume triggers can starve other eligible triggers.
        std::vector<std::size_t> eligibleIndices;
        eligibleIndices.reserve(regs.size());
        for (std::size_t i = 0; i < regs.size(); ++i) {
            if (!isLocallyDeferred(regs[i])) {
                eligibleIndices.push_back(i);
            }
        }
        if (eligibleIndices.empty()) return;

        auto pendingKeysRes = store.listEnabledTriggerKeysWithUnprocessedInputs();
        const bool useSqlInputBatch = pendingKeysRes.has_value();
        std::vector<std::size_t> readyIndices;
        if (useSqlInputBatch) {
            if (pendingKeysRes.value().empty()) return;
            std::unordered_set<std::string> pendingKeySet;
            pendingKeySet.reserve(pendingKeysRes.value().size());
            for (const auto& [wfId, nodeId] : pendingKeysRes.value()) {
                pendingKeySet.insert(wfId + "\x1f" + nodeId);
            }
            readyIndices.reserve(eligibleIndices.size());
            for (const std::size_t regIdx : eligibleIndices) {
                if (pendingKeySet.contains(regs[regIdx].workflowId + "\x1f" + regs[regIdx].nodeId)) {
                    readyIndices.push_back(regIdx);
                }
            }
        } else if (pendingKeysRes.error().code == Errc::Unsupported) {
            readyIndices = std::move(eligibleIndices);
        } else {
            return;
        }
        if (readyIndices.empty()) return;

        std::sort(readyIndices.begin(), readyIndices.end(),
                  [&](std::size_t a, std::size_t b) { return regs[a].id < regs[b].id; });
        if (!lastDispatchedRegId.empty()) {
            const auto pivot = std::find_if(readyIndices.begin(), readyIndices.end(), [&](std::size_t idx) {
                return regs[idx].id > lastDispatchedRegId;
            });
            if (pivot != readyIndices.end() && pivot != readyIndices.begin()) {
                std::rotate(readyIndices.begin(), pivot, readyIndices.end());
            }
        }

        constexpr std::size_t kRegChunkSize = 32U;
        for (std::size_t chunkStart = 0; chunkStart < readyIndices.size(); chunkStart += kRegChunkSize) {
            if (isStopping()) return;
            if (activeJobCount.load(std::memory_order_acquire) >= static_cast<int>(maxConcurrentJobs)) return;

            const std::size_t chunkEnd = std::min(readyIndices.size(), chunkStart + kRegChunkSize);
            const std::size_t chunkCount = chunkEnd - chunkStart;
            const int perKeyLimit = (chunkCount == 1U)
                ? kDispatchBatchSize
                : std::clamp(static_cast<int>((std::max<std::size_t>(maxConcurrentJobs, 16U) * 2U) / chunkCount), 2,
                             kDispatchBatchSize);

            std::unordered_map<std::string, std::vector<TriggerInputRow>> byTriggerKey;
            if (useSqlInputBatch) {
                std::vector<std::pair<std::string, std::string>> chunkKeys;
                chunkKeys.reserve(chunkCount);
                std::unordered_set<std::string> seenChunkKeys;
                for (std::size_t i = chunkStart; i < chunkEnd; ++i) {
                    const TriggerRegistrationRow& reg = regs[readyIndices[i]];
                    const std::string k = reg.workflowId + "\x1f" + reg.nodeId;
                    if (seenChunkKeys.insert(k).second) {
                        chunkKeys.emplace_back(reg.workflowId, reg.nodeId);
                    }
                }
                auto batchRes = store.findUnprocessedInputsForKeys(chunkKeys, perKeyLimit);
                if (batchRes) {
                    for (auto& input : batchRes.value()) {
                        const std::string k = input.runId + "\x1f" + input.nodeId;
                        byTriggerKey[k].push_back(std::move(input));
                    }
                } else if (batchRes.error().code == Errc::Unsupported) {
                    for (std::size_t i = chunkStart; i < chunkEnd; ++i) {
                        const TriggerRegistrationRow& reg = regs[readyIndices[i]];
                        if (auto scoped = tryStoreFor(reg.userId)) {
                            const std::string k = reg.workflowId + "\x1f" + reg.nodeId;
                            if (!byTriggerKey.contains(k)) {
                                byTriggerKey.emplace(
                                    k, scoped->store.findUnprocessedInputs(reg.workflowId, reg.nodeId, perKeyLimit));
                            }
                        }
                    }
                } else {
                    return;
                }
            } else {
                for (std::size_t i = chunkStart; i < chunkEnd; ++i) {
                    const TriggerRegistrationRow& reg = regs[readyIndices[i]];
                    if (auto scoped = tryStoreFor(reg.userId)) {
                        const std::string k = reg.workflowId + "\x1f" + reg.nodeId;
                        if (!byTriggerKey.contains(k)) {
                            byTriggerKey.emplace(
                                k, scoped->store.findUnprocessedInputs(reg.workflowId, reg.nodeId, perKeyLimit));
                        }
                    }
                }
            }

            std::vector<std::size_t> nextIdx(chunkCount, 0);
            std::vector<int> dispatchedCount(chunkCount, 0);
            std::vector<bool> regDone(chunkCount, false);
            bool anyProgress = true;
            while (anyProgress) {
                anyProgress = false;
                for (std::size_t localIdx = 0; localIdx < chunkCount; ++localIdx) {
                    if (isStopping()) return;
                    if (regDone[localIdx]) continue;
                    const TriggerRegistrationRow& reg = regs[readyIndices[chunkStart + localIdx]];
                    const auto kit = byTriggerKey.find(reg.workflowId + "\x1f" + reg.nodeId);
                    if (kit == byTriggerKey.end() || nextIdx[localIdx] >= kit->second.size() ||
                        dispatchedCount[localIdx] >= kDispatchBatchSize) {
                        regDone[localIdx] = true;
                        continue;
                    }
                    const TriggerInputRow& input = kit->second[nextIdx[localIdx]++];
                    const auto attempt = dispatchOneInput(reg, input);
                    if (attempt.globalCapDeferred) return;
                    if (attempt.deferred) {
                        regDone[localIdx] = true;
                        continue;
                    }
                    if (!attempt.jobId && !attempt.refusal) {
                        // Already in-flight input; continue to next input without settling waiters.
                        anyProgress = true;
                        continue;
                    }
                    lastDispatchedRegId = reg.id;
                    ++dispatchedCount[localIdx];
                    anyProgress = true;
                    if (const auto waiterIt = queuedFireWaiters.find(input.inputId); waiterIt != queuedFireWaiters.end()) {
                        auto cb = std::move(waiterIt->second.done);
                        queuedFireWaiters.erase(waiterIt);
                        if (cb) {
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
        }
    }

    void runSweepCycle() {
        if (isStopping()) return;
        auto regsRes = listAllOwnersEnabled();
        if (!regsRes) {
            // Preserve previous/unknown availability on transient daemon error (SCH-LOCK-10, ASTRA-R4-CORE-1).
            return;
        }
        auto regs = std::move(regsRes).value();
        hasEnabledTriggers.store(!regs.empty(), std::memory_order_relaxed);
        availabilityKnown.store(true, std::memory_order_release);
        notifyActiveChangedIfNeeded();

        runScheduleSweep(regs);
        if (isStopping()) return;
        runFileWatchSweep(regs);
        if (isStopping()) return;
        runDispatchPass(regs);
    }

    void workerLoop() {
        refreshEnabledFlag();
        // Run an initial sweep immediately on startup when backgroundSweeps is enabled and
        // triggers exist (or availability is still unknown after a startup probe failure) so
        // already-enabled schedules/file-watches resume without waiting a full interval
        // (ASTRA-R4-CORE-1).
        if (options.backgroundSweeps &&
            (!availabilityKnown.load(std::memory_order_acquire) || hasEnabledTriggers.load(std::memory_order_relaxed)) &&
            !isStopping()) {
            try {
                runSweepCycle();
            } catch (...) {
                std::fprintf(stderr, "nodetool-scheduler: unexpected exception in initial trigger sweep\n");
            }
        }
        const auto nextSweepDelay = [&]() {
            if (!availabilityKnown.load(std::memory_order_acquire)) {
                return std::min(options.sweepInterval, std::chrono::milliseconds(250));
            }
            return options.sweepInterval;
        };
        auto nextSweep = Clock::now() + nextSweepDelay();

        for (;;) {
            std::deque<std::function<void()>> settlements;
            std::deque<QueuedTask> batch;
            bool shouldExit = false;
            {
                std::unique_lock lock(queueMutex);
                while (settlementTasks.empty() && tasks.empty() && !workerExiting) {
                    // ASTRA-R3-CORE-5: if SchedulerService was destroyed after a timed-out
                    // shutdown, once the fence has run and all active jobs have settled,
                    // exit cleanly so Impl and its owned Clients are released instead of leaking.
                    if (abandonOnExit && shutdownFenceReached &&
                        activeJobCount.load(std::memory_order_acquire) == 0) {
                        workerExiting = true;
                        break;
                    }
                    if (options.backgroundSweeps && !isStopping()) {
                        const auto now = Clock::now();
                        auto wakeAt = nextSweep;
                        if (pendingNotifySweepAt && *pendingNotifySweepAt < wakeAt) {
                            wakeAt = *pendingNotifySweepAt;
                        }
                        if (now >= wakeAt) break;
                        // ASTRA-R3-CORE-9: wake whenever notify() shortens the deadline so we
                        // recompute wakeAt under queueMutex instead of sleeping until nextSweep.
                        const std::uint64_t genBeforeWait = notifyDeadlineGeneration;
                        queueCv.wait_until(lock, wakeAt, [&] {
                            return workerExiting || !settlementTasks.empty() || !tasks.empty() ||
                                   notifyDeadlineGeneration != genBeforeWait ||
                                   (abandonOnExit && shutdownFenceReached &&
                                    activeJobCount.load(std::memory_order_acquire) == 0);
                        });
                    } else {
                        queueCv.wait(lock, [&] {
                            return workerExiting || !settlementTasks.empty() || !tasks.empty() ||
                                   (abandonOnExit && shutdownFenceReached &&
                                    activeJobCount.load(std::memory_order_acquire) == 0);
                        });
                    }
                }
                settlements.swap(settlementTasks);
                batch.swap(tasks);
                if (workerExiting && settlements.empty() && batch.empty()) {
                    shouldExit = true;
                }
            }

            if (shouldExit) break;

            for (auto& fn : settlements) {
                try {
                    fn();
                } catch (...) {
                    std::fprintf(stderr, "nodetool-scheduler: unexpected exception in trigger settlement\n");
                }
            }

            for (auto& task : batch) {
                try {
                    if (isStopping()) {
                        if (task.onShutdown) task.onShutdown();
                    } else if (task.run) {
                        task.run();
                    }
                } catch (...) {
                    std::fprintf(stderr, "nodetool-scheduler: unexpected exception in trigger task\n");
                }
            }

            bool doSweep = false;
            if (!isStopping() && options.backgroundSweeps) {
#if defined(NODETOOL_DAEMON_TEST_HOOKS)
                if (options.onBeforeDueSweepCheckForTest) {
                    bool notifyDue = false;
                    {
                        const std::lock_guard lock(queueMutex);
                        notifyDue = pendingNotifySweepAt.has_value() && Clock::now() >= *pendingNotifySweepAt;
                    }
                    if (notifyDue) {
                        options.onBeforeDueSweepCheckForTest();
                    }
                }
#endif
                const std::lock_guard lock(queueMutex);
                // SCH-PERF-1 & ASTRA-R3-CORE-9: prioritize newly arrived RPCs/settlements ahead
                // of sweeps, and retain pendingNotifySweepAt until the sweep actually starts so
                // coalesced notifications are never dropped when a task intervenes.
                if (tasks.empty() && settlementTasks.empty()) {
                    const auto now = Clock::now();
                    if (pendingNotifySweepAt && now >= *pendingNotifySweepAt) {
                        pendingNotifySweepAt.reset();
                        doSweep = true;
                    }
                    if (now >= nextSweep) {
                        doSweep = true;
                    }
                }
            }
            if (doSweep && !isStopping()) {
                try {
                    if (!availabilityKnown.load(std::memory_order_acquire)) {
                        refreshEnabledFlag();
                    }
                    runSweepCycle();
                } catch (...) {
                    std::fprintf(stderr, "nodetool-scheduler: unexpected exception in trigger sweep\n");
                }
                nextSweep = Clock::now() + nextSweepDelay();
            }
        }

        for (const auto& [regId, watched] : watches) {
            persistWatchCursor(regId, watched);
        }
        watches.clear();

        for (auto& [inputId, waiter] : queuedFireWaiters) {
            if (waiter.done) {
                TriggerRpcOutcome outcome;
                outcome.error = wire::WireError::make(ErrorCode::ShuttingDown, "trigger scheduler is shutting down");
                waiter.done(std::move(outcome));
            }
        }
        queuedFireWaiters.clear();

        {
            const std::lock_guard lock(queueMutex);
            workerExited = true;
        }
        workerExitedCv.notify_all();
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
    options.pythonWorkerUrl = trimAscii(options.pythonWorkerUrl);
    if (options.pythonWorkerUrl.empty()) {
        options.pythonWorkerUrl = firstEnvNonEmpty({"NODETOOL_PYTHON_WORKER_URL", "NODETOOL_WORKER_URL"});
    }
    options.pythonWorkerToken = trimAscii(options.pythonWorkerToken);
    if (options.pythonWorkerToken.empty()) {
        options.pythonWorkerToken = firstEnvNonEmpty({"NODETOOL_PYTHON_WORKER_TOKEN", "NODETOOL_WORKER_TOKEN"});
    }
    options.pythonWorkerCmd = trimAscii(options.pythonWorkerCmd);
    if (options.pythonWorkerCmd.empty()) {
        options.pythonWorkerCmd = firstEnvNonEmpty({"NODETOOL_PYTHON_BRIDGE_CMD"});
    }

    // Shared between SchedulerService, workerThread, and weak references in active job threads.
    auto impl = std::make_shared<Impl>(std::move(options));
    // Reconcile interrupted/orphaned scheduler jobs BEFORE enabling sweeps or dispatching new inputs (W2-2, FS-10).
    if (auto reconciled = impl->reconcileInterruptedJobs(); !reconciled) {
        return reconciled.error();
    }
    const auto initialActiveRes = impl->hasAnyEnabledTriggers();
    if (initialActiveRes) {
        impl->hasEnabledTriggers.store(initialActiveRes.value(), std::memory_order_relaxed);
        impl->availabilityKnown.store(true, std::memory_order_release);
        impl->lastReportedActive.store(initialActiveRes.value(), std::memory_order_relaxed);
    } else {
        // ASTRA-R4-CORE-1: preserve unknown startup availability as active until a retry
        // probe or sweep succeeds so standalone scheduler never idle-exits prematurely.
        impl->hasEnabledTriggers.store(false, std::memory_order_relaxed);
        impl->availabilityKnown.store(false, std::memory_order_release);
        impl->lastReportedActive.store(true, std::memory_order_relaxed);
    }
    impl->workerThread = std::thread([impl] { impl->workerLoop(); });
    return std::make_unique<SchedulerService>(std::move(impl));
}

SchedulerService::SchedulerService(std::shared_ptr<Impl> impl) : m_impl(std::move(impl)) {}

SchedulerService::~SchedulerService() {
    if (m_impl) {
        if (shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(5)) != ShutdownStatus::Complete) {
            // ASTRA-R3-CORE-5: let an abandoned surviving worker exit cleanly once its in-flight
            // dispatch/jobs finish unwinding, while Impl keeps primaryClient alive until exit.
            {
                const std::lock_guard lock(m_impl->queueMutex);
                m_impl->abandonOnExit = true;
            }
            m_impl->queueCv.notify_one();
        }
    }
}

void SchedulerService::notify() {
    if (!m_impl) return;
    {
        const std::lock_guard lock(m_impl->queueMutex);
        if (!m_impl->acceptingNewWork || !m_impl->options.backgroundSweeps) return;
        // SCH-PERF-1 & ASTRA-R3-CORE-9: coalesce bursts of notify() pokes into one sweep
        // after a short delay, bumping notifyDeadlineGeneration so an idle wait_until
        // recomputes its shorter deadline immediately.
        const auto rawDelay = std::max(std::chrono::milliseconds(0), m_impl->options.notifyCoalesceDelay);
        const auto delay = std::min(rawDelay, std::max(std::chrono::milliseconds(1), m_impl->options.sweepInterval / 2));
        const auto due = Impl::Clock::now() + delay;
        if (!m_impl->pendingNotifySweepAt || due < *m_impl->pendingNotifySweepAt) {
            m_impl->pendingNotifySweepAt = due;
            ++m_impl->notifyDeadlineGeneration;
        }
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
    // Shared between the normal task and onShutdown handler so exactly one invokes done (Rule 1).
    auto cb = std::make_shared<std::function<void(TriggerRpcOutcome)>>(std::move(done));
    (void)m_impl->postTask(
        [impl = m_impl, userId = std::move(userId), workflowId = std::move(workflowId), cb]() {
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
            if (*cb) (*cb)(std::move(outcome));
        },
        [impl = m_impl, cb]() {
            if (*cb) (*cb)(TriggerRpcOutcome{wire::WireError::make(ErrorCode::ShuttingDown, "trigger scheduler is shutting down"), Json::object(), impl->computeActive()});
        });
}

void SchedulerService::listRunning(std::string userId, std::function<void(TriggerRpcOutcome)> done) {
    // Shared between the normal task and onShutdown handler so exactly one invokes done (Rule 1).
    auto cb = std::make_shared<std::function<void(TriggerRpcOutcome)>>(std::move(done));
    (void)m_impl->postTask(
        [impl = m_impl, userId = std::move(userId), cb]() {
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
            if (*cb) (*cb)(std::move(outcome));
        },
        [impl = m_impl, cb]() {
            if (*cb) (*cb)(TriggerRpcOutcome{wire::WireError::make(ErrorCode::ShuttingDown, "trigger scheduler is shutting down"), Json::object(), impl->computeActive()});
        });
}

void SchedulerService::startTrigger(std::string userId, std::string id, std::function<void(TriggerRpcOutcome)> done) {
    // Shared between the normal task and onShutdown handler so exactly one invokes done (Rule 1).
    auto cb = std::make_shared<std::function<void(TriggerRpcOutcome)>>(std::move(done));
    (void)m_impl->postTask(
        [impl = m_impl, userId = std::move(userId), id = std::move(id), cb]() {
            TriggerRpcOutcome outcome;
            try {
                auto scoped = impl->requireStoreFor(userId);
                outcome.result = scoped.store.startTrigger(userId, id, impl->nowMs());
                impl->refreshEnabledFlag();
                // SCH-PERF-3: only run a targeted baseline scan when starting a file_watch trigger.
                if (impl->options.backgroundSweeps && outcome.result.value("kind", std::string()) == "file_watch") {
                    impl->runFileWatchBaselineForRegistration(outcome.result.value("id", std::string()), userId);
                }
            } catch (const Refusal& refusal) {
                outcome.error = refusal.error;
            } catch (const std::exception& ex) {
                outcome.error = wire::WireError::make(ErrorCode::Internal, ex.what());
            }
            outcome.active = impl->computeActive();
            if (*cb) (*cb)(std::move(outcome));
        },
        [impl = m_impl, cb]() {
            if (*cb) (*cb)(TriggerRpcOutcome{wire::WireError::make(ErrorCode::ShuttingDown, "trigger scheduler is shutting down"), Json::object(), impl->computeActive()});
        });
}

void SchedulerService::stopTrigger(std::string userId, std::string id, std::function<void(TriggerRpcOutcome)> done) {
    // Shared between the normal task and onShutdown handler so exactly one invokes done (Rule 1).
    auto cb = std::make_shared<std::function<void(TriggerRpcOutcome)>>(std::move(done));
    (void)m_impl->postTask(
        [impl = m_impl, userId = std::move(userId), id = std::move(id), cb]() {
            TriggerRpcOutcome outcome;
            try {
                auto scoped = impl->requireStoreFor(userId);
                const Json reg = scoped.store.stopTrigger(userId, id, impl->nowMs());
                const std::string fullId = reg.value("id", std::string());
                if (const auto wit = impl->watches.find(fullId); wit != impl->watches.end()) {
                    impl->persistWatchCursor(fullId, wit->second);
                    impl->watches.erase(wit);
                }
                impl->scheduleTimingCache.erase(fullId);
                impl->scheduleNodeCache.erase(fullId);
                // SCH-LOCK-5: stopping a trigger must settle any queued fire waiters for it.
                impl->settleQueuedWaitersForRegistration(
                    fullId, wire::WireError::make(ErrorCode::Cancelled, "Trigger stopped before queued fire could start"), true);
                outcome.result = reg;
                impl->refreshEnabledFlag();
            } catch (const Refusal& refusal) {
                outcome.error = refusal.error;
            } catch (const std::exception& ex) {
                outcome.error = wire::WireError::make(ErrorCode::Internal, ex.what());
            }
            outcome.active = impl->computeActive();
            if (*cb) (*cb)(std::move(outcome));
        },
        [impl = m_impl, cb]() {
            if (*cb) (*cb)(TriggerRpcOutcome{wire::WireError::make(ErrorCode::ShuttingDown, "trigger scheduler is shutting down"), Json::object(), impl->computeActive()});
        });
}

void SchedulerService::fireTrigger(std::string userId, std::string registrationId, Json payload,
                                   std::optional<std::string> idempotencyKey, std::function<void(TriggerRpcOutcome)> done) {
    // Shared between the normal task and onShutdown handler so exactly one invokes done (Rule 1).
    auto cb = std::make_shared<std::function<void(TriggerRpcOutcome)>>(std::move(done));
    (void)m_impl->postTask(
        [impl = m_impl, userId = std::move(userId), registrationId = std::move(registrationId), payload = std::move(payload),
         idempotencyKey = std::move(idempotencyKey), cb]() mutable {
            TriggerRpcOutcome outcome;
            try {
                auto scoped = impl->requireStoreFor(userId);
                const auto fire = scoped.store.prepareManualFire(userId, registrationId, payload, idempotencyKey, impl->nowMs());
                // SCH-LOCK-5: refuse duplicate concurrent fire for an already queued or running inputId
                // instead of overwriting the existing queued waiter callback.
                if (impl->queuedFireWaiters.contains(fire.inputId) || impl->inflightInputs.contains(fire.inputId)) {
                    outcome.error = wire::WireError::make(ErrorCode::Conflict, "This idempotency key is already queued or running");
                    outcome.active = impl->computeActive();
                    if (*cb) (*cb)(std::move(outcome));
                    return;
                }
                const auto input = scoped.store.findUnprocessedInputByInputId(fire.inputId);
                if (!input) {
                    outcome.error = wire::WireError::make(ErrorCode::Conflict, "This idempotency key was already fired");
                    outcome.active = impl->computeActive();
                    if (*cb) (*cb)(std::move(outcome));
                    return;
                }
                const auto attempt = impl->dispatchOneInput(fire.registration, *input);
                if (attempt.deferred) {
                    impl->queuedFireWaiters.emplace(
                        fire.inputId,
                        Impl::QueuedFireWaiter{fire.registration.id, input->id, userId, std::move(*cb)});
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
            if (*cb) (*cb)(std::move(outcome));
        },
        [impl = m_impl, cb]() {
            if (*cb) (*cb)(TriggerRpcOutcome{wire::WireError::make(ErrorCode::ShuttingDown, "trigger scheduler is shutting down"), Json::object(), impl->computeActive()});
        });
}

void SchedulerService::cancelJob(std::string userId, std::string jobId, std::function<void(TriggerRpcOutcome)> done) {
    // Shared between the normal task and onShutdown handler so exactly one invokes done (Rule 1).
    auto cb = std::make_shared<std::function<void(TriggerRpcOutcome)>>(std::move(done));
    (void)m_impl->postTask(
        [impl = m_impl, userId = std::move(userId), jobId = std::move(jobId), cb]() {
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
            if (*cb) (*cb)(std::move(outcome));
        },
        [impl = m_impl, cb]() {
            if (*cb) (*cb)(TriggerRpcOutcome{wire::WireError::make(ErrorCode::ShuttingDown, "trigger scheduler is shutting down"), Json::object(), impl->computeActive()});
        });
}

bool SchedulerService::runSweepNowForTest(std::chrono::milliseconds timeout) {
    // Thread-safe: `m` guards `done` and `error` shared between caller and worker thread.
    struct WaitState {
        std::mutex m;
        std::condition_variable cv;
        bool done = false;
        std::exception_ptr error;
    };
    // Shared between caller and worker callback so mutex/cv stay alive across timeout/shutdown (Rule 1).
    auto st = std::make_shared<WaitState>();
    const auto signalDone = [st]() {
        const std::lock_guard lock(st->m);
        st->done = true;
        st->cv.notify_one();
    };
    (void)m_impl->postTask(
        [impl = m_impl, st]() {
            // ASTRA-R3-CORE-22: scope guard always completes the wait and propagates exceptions.
            // Thread affinity: worker thread only.
            struct SweepGuard {
                // Shared with caller waiting on WaitState::cv (Rule 1).
                std::shared_ptr<WaitState> state;
                std::exception_ptr err;
                explicit SweepGuard(std::shared_ptr<WaitState> s) : state(std::move(s)) {}
                SweepGuard(const SweepGuard&) = delete;
                SweepGuard& operator=(const SweepGuard&) = delete;
                SweepGuard(SweepGuard&&) = delete;
                SweepGuard& operator=(SweepGuard&&) = delete;
                ~SweepGuard() {
                    const std::lock_guard lock(state->m);
                    state->error = err;
                    state->done = true;
                    state->cv.notify_one();
                }
            } guard{st};
            try {
                impl->runSweepCycle();
            } catch (...) {
                guard.err = std::current_exception();
            }
        },
        signalDone);
    std::unique_lock lock(st->m);
    if (!st->cv.wait_for(lock, timeout, [&] { return st->done; })) {
        return false;
    }
    if (st->error) {
        std::rethrow_exception(st->error);
    }
    return true;
}

bool SchedulerService::waitForIdleForTest(std::chrono::milliseconds timeout) {
    const auto deadline = std::chrono::steady_clock::now() + timeout;
    for (;;) {
        if (m_impl->isStopping()) {
            const std::lock_guard lock(m_impl->jobsMutex);
            return m_impl->jobs.empty() && m_impl->joiningJobThreads == 0 &&
                   m_impl->activeJobCount.load(std::memory_order_acquire) == 0;
        }
        {
            std::unique_lock lock(m_impl->jobsMutex);
            const auto allDone = [&] {
                return m_impl->joiningJobThreads == 0 &&
                       std::all_of(m_impl->jobs.begin(), m_impl->jobs.end(),
                                   [](const auto& j) { return j->finished && j->finished->load(std::memory_order_acquire); });
            };
            if (!m_impl->jobsCv.wait_until(lock, deadline, allDone)) return false;
        }
        // Thread-safe: `m` guards `flushed` shared between caller and worker thread.
        struct FlushState {
            std::mutex m;
            std::condition_variable cv;
            bool flushed = false;
        };
        // Shared between caller and worker callback so mutex/cv stay alive across timeout/shutdown (Rule 1).
        auto st = std::make_shared<FlushState>();
        const auto signalFlushed = [st]() {
            const std::lock_guard lock(st->m);
            st->flushed = true;
            st->cv.notify_one();
        };
        // ASTRA-R4-CORE-16: reap and join any finished jobs inside the worker barrier before
        // signaling `flushed` so waitForIdleForTest never times out when a runner published
        // `finishedFlag = true` after its settlement had already run.
        (void)m_impl->postTask(
            [impl = m_impl, st]() {
                impl->reapFinishedJobsOnWorker();
                const std::lock_guard lock(st->m);
                st->flushed = true;
                st->cv.notify_one();
            },
            signalFlushed);
        {
            std::unique_lock lock(st->m);
            if (!st->cv.wait_until(lock, deadline, [&] { return st->flushed; })) return false;
        }
        {
            const std::lock_guard lock(m_impl->jobsMutex);
            if (m_impl->jobs.empty() && m_impl->joiningJobThreads == 0 &&
                m_impl->activeJobCount.load(std::memory_order_acquire) == 0) {
                return true;
            }
        }
        if (std::chrono::steady_clock::now() >= deadline) return false;
    }
}

ShutdownStatus SchedulerService::shutdown(std::chrono::steady_clock::time_point deadline) {
    if (!m_impl) return ShutdownStatus::Complete;

    // SCH-LOCK-3, FS-1, ASTRA-R3-CORE-5 & ASTRA-R3-CORE-6:
    // Thread-safe, idempotent two-phase shutdown:
    // Phase 1: stop accepting new work, abort sweeps/scans, cancel active jobs, and wait for a
    // single worker fence settlement proving no further ActiveJob can be launched. If the fence
    // times out, return TimedOut WITHOUT closing settlement admission so an in-flight dispatch
    // can still unwind cleanly on a subsequent shutdown attempt.
    {
        const std::lock_guard lock(m_impl->queueMutex);
        m_impl->acceptingNewWork = false;
        m_impl->pendingNotifySweepAt.reset();
        m_impl->stopRequested.store(true, std::memory_order_release);
        if (!m_impl->shutdownFencePosted && !m_impl->workerExited) {
            m_impl->shutdownFencePosted = true;
            std::weak_ptr<Impl> weakImpl = m_impl;
            m_impl->settlementTasks.push_back([weakImpl]() {
                if (auto impl = weakImpl.lock()) {
                    {
                        const std::lock_guard fenceLock(impl->queueMutex);
                        impl->shutdownFenceReached = true;
                    }
                    impl->workerExitedCv.notify_all();
                }
            });
        }
    }
    m_impl->queueCv.notify_one();

    // Close launch admission and signal any already-running jobs under jobsMutex so launch-fence
    // release is strictly serialized against shutdown publication (ASTRA-R4-CORE-3).
    {
        const std::lock_guard lock(m_impl->jobsMutex);
        m_impl->launchClosed = true;
        for (auto& job : m_impl->jobs) {
            if (job->cancelFlag) job->cancelFlag->store(true, std::memory_order_release);
        }
    }

    // Wait for the worker fence to confirm any in-flight sweep or dispatchOneInput has returned.
    {
        std::unique_lock lock(m_impl->queueMutex);
        const bool fenceOk = m_impl->workerExitedCv.wait_until(
            lock, deadline, [&] { return m_impl->shutdownFenceReached || m_impl->workerExited; });
        if (!fenceOk) {
            return ShutdownStatus::TimedOut;
        }
    }

    // Cancel any job launched right before the fence and wait for all active job threads to finish
    // and be joined (tracking joiningJobThreads so concurrent shutdown() callers wait too).
    for (;;) {
        std::vector<std::unique_ptr<Impl::ActiveJob>> finishedJobs;
        bool allJobsReaped = false;
        {
            std::unique_lock lock(m_impl->jobsMutex);
            for (auto& job : m_impl->jobs) {
                if (job->cancelFlag) job->cancelFlag->store(true, std::memory_order_release);
            }
            const auto readyToReapOrDone = [&] {
                if (m_impl->jobs.empty() && m_impl->joiningJobThreads == 0) return true;
                return std::any_of(m_impl->jobs.begin(), m_impl->jobs.end(),
                                   [](const auto& j) { return j->finished && j->finished->load(std::memory_order_acquire); });
            };
            const bool signaled = m_impl->jobsCv.wait_until(lock, deadline, readyToReapOrDone);
            finishedJobs = m_impl->takeFinishedJobsLocked();
            m_impl->joiningJobThreads += finishedJobs.size();
            allJobsReaped = m_impl->jobs.empty() && m_impl->joiningJobThreads == 0;
            if (!signaled && finishedJobs.empty() && !allJobsReaped) {
                return ShutdownStatus::TimedOut;
            }
        }
        if (!finishedJobs.empty()) {
            Impl::joinJobs(finishedJobs);
            {
                const std::lock_guard lock(m_impl->jobsMutex);
                m_impl->joiningJobThreads -= finishedJobs.size();
                allJobsReaped = m_impl->jobs.empty() && m_impl->joiningJobThreads == 0;
            }
            m_impl->jobsCv.notify_all();
        }
        if (allJobsReaped) break;
        if (std::chrono::steady_clock::now() >= deadline) {
            const std::lock_guard lock(m_impl->jobsMutex);
            if (!m_impl->jobs.empty() || m_impl->joiningJobThreads > 0) {
                return ShutdownStatus::TimedOut;
            }
            break;
        }
    }

    // Phase 2: all active jobs have posted their settlements and joined; tell workerThread to
    // drain every remaining settlement task, persist file-watch cursors, and exit within deadline.
    {
        const std::lock_guard lock(m_impl->queueMutex);
        m_impl->workerExiting = true;
    }
    m_impl->queueCv.notify_one();

    // ASTRA-R3-CORE-6: elect exactly one caller to move and join workerThread while concurrent
    // shutdown() callers wait on workerExitedCv for `workerJoined`.
    std::thread toJoin;
    {
        std::unique_lock lock(m_impl->queueMutex);
        const bool workerDone = m_impl->workerExitedCv.wait_until(
            lock, deadline, [&] { return m_impl->workerExited; });
        if (!workerDone) {
            return ShutdownStatus::TimedOut;
        }
        if (m_impl->workerJoined) {
            return ShutdownStatus::Complete;
        }
        if (!m_impl->workerJoining) {
            m_impl->workerJoining = true;
            toJoin = std::move(m_impl->workerThread);
        } else {
            const bool joined = m_impl->workerExitedCv.wait_until(
                lock, deadline, [&] { return m_impl->workerJoined; });
            return joined ? ShutdownStatus::Complete : ShutdownStatus::TimedOut;
        }
    }
    if (toJoin.joinable()) {
        toJoin.join();
    }
    {
        const std::lock_guard lock(m_impl->queueMutex);
        m_impl->workerJoined = true;
    }
    m_impl->workerExitedCv.notify_all();
    return ShutdownStatus::Complete;
}

} // namespace nodetool::daemon::scheduler
