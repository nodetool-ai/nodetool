// The project lock file `.nodetool/open.lock` (technical design, "Deletion,
// restore and storage", WP2.13). The process that opens a local project for
// writing holds it. It names the app, the process id, the host, the process
// start time and the project id. A second process opens the project
// read-only and names the holder (AC25).
//
// A copied folder carries the file, so a lock is stale, and is replaced, when
// it names another project id, or a process on this host that is not running
// with that start time. A lock from another host cannot be checked: the app
// offers to open read-only, or calls takeOver() after the person confirms
// that no other computer has the project open (TC105).
//
// The in-process folder queue of the bundled server (RF22) cannot give AC25,
// because the two apps are separate processes.
#pragma once

#include <chrono>
#include <cstdint>
#include <filesystem>
#include <functional>
#include <map>
#include <memory>
#include <mutex>
#include <optional>
#include <set>
#include <string>
#include <string_view>
#include <utility>

namespace nodetool::account {

// What the lock file names. `startTime` is an opaque token of the platform
// (boot id and clock ticks on Linux, seconds and microseconds on macOS, the
// creation FILETIME on Windows), compared only for equality.
struct ProjectLockHolder {
  std::string app;
  int64_t pid = 0;
  std::string host;
  std::string startTime;
  std::string projectId;
  bool operator==(const ProjectLockHolder&) const = default;
};

// The JSON the file holds: {"app","pid","host","start_time","project_id"}.
std::string serializeProjectLock(const ProjectLockHolder& holder);
// Nullopt for a malformed file, which counts as no lock.
std::optional<ProjectLockHolder> parseProjectLock(std::string_view bytes);

// Classification of a local process probe. Distinguishes confirmed absence/
// death from a live process with a verifiable start-time token and from an
// indeterminate probe (e.g. EACCES, EPERM, truncated /proc read, or transient
// OS error), which callers must treat conservatively as potentially live.
enum class ProcessIdentityStatus {
  ConfirmedDead,
  Alive,
  Indeterminate,
};

struct ProcessIdentity {
  ProcessIdentityStatus status = ProcessIdentityStatus::Indeterminate;
  // Non-empty iff status == ProcessIdentityStatus::Alive.
  std::string startTime;
  bool operator==(const ProcessIdentity&) const = default;
};

using ProcessIdentityFn = std::function<ProcessIdentity(int64_t pid)>;
ProcessIdentity probeProcessIdentity(int64_t pid);

// This process as a holder of `projectId`, for the app named `app`.
ProjectLockHolder currentProcessHolder(std::string_view app, std::string_view projectId);
std::string currentHostName();

enum class ProjectLockOutcome {
  // This process holds the lock now, or held it already.
  Acquired,
  // A running process on this host holds it. Open read-only.
  HeldOnThisHost,
  // A process on another host holds it. Open read-only, or take over after
  // the person confirms.
  HeldOnOtherHost,
  // The folder or the file cannot be written. `error` says why.
  Failed,
};

struct ProjectLockResult {
  ProjectLockOutcome outcome = ProjectLockOutcome::Failed;
  // The holder the file names, for the two Held outcomes.
  std::optional<ProjectLockHolder> holder;
  std::string error;
};

// The path of the lock file in a project folder.
std::filesystem::path projectLockPath(const std::filesystem::path& projectFolder);

// Takes the lock for `self` unless a live holder has it. The check and the
// write run under an operating system lock on `.nodetool/open.lock.guard`,
// so two processes that open the folder at once cannot both win.
//
// Thread affinity: thread-safe. Concurrent calls exclude each other through
// the guard file.
ProjectLockResult acquireProjectLock(const std::filesystem::path& projectFolder,
                                     const ProjectLockHolder& self,
                                     const ProcessIdentityFn& identityOf = probeProcessIdentity);

// Replaces any holder with `self`, after the person confirmed that the other
// computer does not have the project open.
ProjectLockResult takeOverProjectLock(const std::filesystem::path& projectFolder,
                                      const ProjectLockHolder& self);

// Removes the file when it still names `self`. A lock another process took
// over in the meantime stays.
void releaseProjectLock(const std::filesystem::path& projectFolder, const ProjectLockHolder& self);

// Default time acquire/release waits for `.nodetool/open.lock.guard`.
inline constexpr std::chrono::milliseconds kDefaultProjectLockGuardTimeout{5000};

// The project locks of one process, counted per folder and project, so two
// windows of one app on one project remove the file only when the last one
// lets go. Each app keeps one, owned by its main window or main(), and every
// window borrows it.
//
// Thread affinity: thread-safe. `mutex_` guards `counts_`,
// `pendingDiskRelease_`, and `keyEntries_`.
//
// Ownership: the object owns no file handle. Its destructor releases every
// lock it still counts or has pending disk cleanup for.
class ProjectLocks {
public:
  explicit ProjectLocks(std::string app);
  // Test seam: `process` stands in for this process (its project id is
  // ignored), `identityOf` stands in for the process table, and
  // `guardTimeout` bounds `.nodetool/open.lock.guard` waits.
  ProjectLocks(ProjectLockHolder process, ProcessIdentityFn identityOf,
               std::chrono::milliseconds guardTimeout = kDefaultProjectLockGuardTimeout);
  ~ProjectLocks();
  ProjectLocks(const ProjectLocks&) = delete;
  ProjectLocks& operator=(const ProjectLocks&) = delete;

  // acquireProjectLock for this process. An Acquired outcome counts one
  // holder, which release() gives back.
  ProjectLockResult acquire(const std::filesystem::path& projectFolder, std::string_view projectId);
  // takeOverProjectLock for this process, counted like acquire().
  ProjectLockResult takeOver(const std::filesystem::path& projectFolder, std::string_view projectId);
  // Gives back one count. The last one removes the file.
  void release(const std::filesystem::path& projectFolder, std::string_view projectId);
  // The holder this process writes for `projectId`.
  ProjectLockHolder self(std::string_view projectId) const;

private:
  using Key = std::pair<std::string, std::string>;
  // Per-key serialization slot.
  //
  // Thread affinity: guarded by ProjectLocks::mutex_. `mutex` is shared
  // between `keyEntries_` and callers executing disk lock operations on a
  // single key after releasing `mutex_`, so unrelated project folders do not
  // serialize on each other and the per-key mutex outlives unlock/erase.
  struct KeyEntry {
    std::shared_ptr<std::mutex> mutex;
    size_t active = 0;
  };
  static Key key(const std::filesystem::path& projectFolder, std::string_view projectId);
  std::shared_ptr<std::mutex> enterKey(const Key& k);
  void leaveKey(const Key& k);

  const ProcessIdentityFn identityOf_;
  const ProjectLockHolder process_;
  const std::chrono::milliseconds guardTimeout_;
  std::mutex mutex_;
  std::map<Key, int> counts_;
  // Keys whose final logical reference was released while the on-disk lock
  // removal failed; tracked separately from `counts_` so a later acquire
  // never creates a phantom reference and destructor/retry still cleans disk.
  std::set<Key> pendingDiskRelease_;
  std::map<Key, KeyEntry> keyEntries_;
};

} // namespace nodetool::account
