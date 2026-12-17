#pragma once

#include "nodetool/core/result.h"
#include "nodetool/daemon/wire/messages.h"

#include <nlohmann/json.hpp>

#include <cstdint>
#include <filesystem>
#include <optional>
#include <string>
#include <string_view>

// Endpoint names of daemon.md 4.1 and the per-folder files of 6.1.
// Free functions, thread-safe. Only readFolderIdentity, runtimeDir and
// caseRuleFor and envUtf8 touch the file system or the environment.
namespace nodetool::daemon::wire {

// st_dev and st_ino on POSIX. The volume serial number and the file index on Windows.
struct FolderIdentity {
    std::uint64_t volume = 0;
    std::uint64_t file = 0;
    friend bool operator==(const FolderIdentity&, const FolderIdentity&) = default;
};

// Creates dbDir when it is missing, opens it and reads its identity.
// Refuses a path that is not a directory.
Result<FolderIdentity> readFolderIdentity(const std::filesystem::path& dbDir);
// The identity of a folder that exists. It creates nothing.
std::optional<FolderIdentity> existingFolderIdentity(const std::filesystem::path& dir) noexcept;

// The current user's SID as text on Windows, which leads the endpoint key
// there (4.1). Empty on POSIX.
Result<std::string> currentUserSid();

// A path as UTF-8 text and back. `path.string()` uses the ANSI code page on
// Windows, so text that crosses the wire or names a file uses these.
inline std::string pathUtf8(const std::filesystem::path& path) {
    const std::u8string text = path.u8string();
    return std::string(text.begin(), text.end());
}
inline std::filesystem::path pathFromUtf8(std::string_view text) {
    return std::filesystem::path(std::u8string(text.begin(), text.end()));
}

// One variable of the environment as UTF-8 text, or "" when it is not set.
// Windows reads the wide environment, because `getenv` there gives the ANSI
// code page. The caller makes sure that no thread changes the environment.
std::string envUtf8(const char* name);

// The first 16 hex characters of SHA-256 over "<volume>\n<file>", with
// "<sid>\n" first when windowsSid is not empty.
std::string endpointKey(FolderIdentity identity, std::string_view windowsSid = {});
// The 64 lowercase hex characters of SHA-256 over `bytes`: hello.app.manifestHash (5.3).
std::string sha256Hex(std::string_view bytes);

// $XDG_RUNTIME_DIR on Linux (fallback /tmp/nodetool-<uid>), and
// confstr(_CS_DARWIN_USER_TEMP_DIR) on macOS. Unsupported on Windows.
Result<std::filesystem::path> runtimeDir();

inline constexpr std::string_view kEndpointFolderName = "nodetool-daemon";
// The folder of the files that belong to the user and to no data folder, such
// as master-key.lock (D9): <rt>/nodetool-daemon on POSIX, and
// %LOCALAPPDATA%\nodetool-daemon on Windows, which has no <rt>. It creates nothing.
Result<std::filesystem::path> userRuntimeDir();
// Selects the user runtime folder from the shell known folder or a fallback
// LOCALAPPDATA folder.
Result<std::filesystem::path> resolveUserRuntimeDir(const std::filesystem::path& knownFolder,
                                                    const std::filesystem::path& fallbackLocalAppData);
// The longest socket path that fits sun_path with its terminating NUL.
#if defined(__APPLE__)
inline constexpr std::size_t kMaxSocketPathBytes = 103;
#else
inline constexpr std::size_t kMaxSocketPathBytes = 107;
#endif

// <rt>/nodetool-daemon. Mode 0700, owned by the user (4.1).
std::filesystem::path endpointDir(const std::filesystem::path& runtime);
// <rt>/nodetool-daemon/<key>.sock. Invalid when the path does not fit sun_path.
Result<std::filesystem::path> socketPath(const std::filesystem::path& runtime, std::string_view key);
// \\.\pipe\nodetool-daemon-<key>
std::string pipeName(std::string_view key);

inline constexpr std::string_view kWriterLockFileName = "writer.lock";
inline constexpr std::string_view kDaemonRecordFileName = "daemon.json";
inline constexpr std::string_view kDaemonLockAppName = "nodetool-daemon";
inline constexpr std::uint64_t kDaemonLogRotateBytes = 10ULL * 1024U * 1024U;
inline constexpr int kDaemonLogFilesKept = 2;

// <dbDir>/writer.lock: the OS lock and the holder record (D2, D7).
std::filesystem::path writerLockPath(const std::filesystem::path& dbDir);
// <dbDir>/daemon.json: diagnostics only.
std::filesystem::path daemonRecordPath(const std::filesystem::path& dbDir);
// <dbDir>/logs/daemon.log
std::filesystem::path daemonLogPath(const std::filesystem::path& dbDir);

// How a folder compares file names (4.1, "Same database").
enum class CaseRule : std::uint8_t { Exact, Fold };
// Fold on Windows, Fold on macOS when pathconf(_PC_CASE_SENSITIVE) is 0, Exact on Linux.
Result<CaseRule> caseRuleFor(const std::filesystem::path& folder);
// Fold compares without Unicode case (daemon.md 4.1, Q9): the system's fold on
// macOS and on Windows, and a simple fold of the Latin, Greek and Cyrillic
// blocks on Linux.
bool sameFileName(std::string_view a, std::string_view b, CaseRule rule) noexcept;
// Two paths name one database when their folders have one identity and their names are equal.
bool sameDatabase(FolderIdentity folderA, std::string_view nameA, FolderIdentity folderB,
                  std::string_view nameB, CaseRule rule) noexcept;

// The daemon.json record of 6.1. Immutable value.
struct DaemonRecord {
    std::uint32_t record = 1;
    std::int64_t pid = 0;
    std::int64_t startedAtMs = 0;
    std::string instanceId;
    std::string endpoint;
    ProtocolRange protocol;
    std::string daemonVersion;
    std::string dataDir;
    std::string database;
};
nlohmann::json toJson(const DaemonRecord& value);
Result<DaemonRecord> parseDaemonRecord(const nlohmann::json& value);

} // namespace nodetool::daemon::wire
