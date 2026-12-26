#include "nodetool/account/project_lock.h"

#include "nodetool/account/storage.h"

#include <nlohmann/json.hpp>

#include <array>
#include <chrono>
#include <fstream>
#include <limits>
#include <sstream>
#include <system_error>
#include <utility>

#ifdef _WIN32
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#else
#include <csignal>
#include <cerrno>
#include <unistd.h>
#ifdef __APPLE__
#include <libproc.h>
#include <sys/proc.h>
#include <sys/proc_info.h>
#include <sys/sysctl.h>
#endif
#endif

namespace nodetool::account {

namespace {

// How long acquire waits for another process that is checking the same
// folder. The check is a read and a write, so this is never reached unless
// the guard file sits on a file system that does not answer.
constexpr std::chrono::milliseconds kGuardTimeout = kDefaultProjectLockGuardTimeout;

std::filesystem::path guardPath(const std::filesystem::path& projectFolder) {
  return projectFolder / ".nodetool" / "open.lock.guard";
}

enum class HolderReadStatus {
  Valid,
  NotFound,
  Malformed,
  ReadError,
};

struct HolderReadResult {
  HolderReadStatus status = HolderReadStatus::ReadError;
  std::optional<ProjectLockHolder> holder;
};

HolderReadResult readHolder(const std::filesystem::path& path) {
  const FileReadResult raw = readWholeFileResult(path);
  switch (raw.status) {
  case FileReadStatus::NotFound:
    return {HolderReadStatus::NotFound, std::nullopt};
  case FileReadStatus::TooLarge:
    return {HolderReadStatus::Malformed, std::nullopt};
  case FileReadStatus::Error:
    return {HolderReadStatus::ReadError, std::nullopt};
  case FileReadStatus::Ok:
    break;
  }
  auto parsed = parseProjectLock(raw.content);
  if (!parsed) {
    return {HolderReadStatus::Malformed, std::nullopt};
  }
  return {HolderReadStatus::Valid, std::move(parsed)};
}

ProjectLockResult writeHolder(const std::filesystem::path& projectFolder, const ProjectLockHolder& self) {
  if (!writeFileAtomically(projectLockPath(projectFolder), serializeProjectLock(self))) {
    return {ProjectLockOutcome::Failed, std::nullopt, "The project lock file could not be written."};
  }
  return {ProjectLockOutcome::Acquired, std::nullopt, {}};
}

#ifndef _WIN32
enum class PidExistence {
  ConfirmedDead,
  Live,
  Indeterminate,
};

// Probes whether a POSIX PID exists. Returns ConfirmedDead only for invalid
// PIDs or ESRCH; EPERM or any unexpected error is Indeterminate.
PidExistence probePidExistence(int64_t pid) {
  if (pid <= 0 || pid > std::numeric_limits<pid_t>::max()) {
    return PidExistence::ConfirmedDead;
  }
  if (::kill(static_cast<pid_t>(pid), 0) == 0) {
    return PidExistence::Live;
  }
  return errno == ESRCH ? PidExistence::ConfirmedDead : PidExistence::Indeterminate;
}
#endif

bool releaseProjectLockImpl(const std::filesystem::path& projectFolder, const ProjectLockHolder& self,
                            std::chrono::milliseconds guardTimeout = kGuardTimeout) {
  auto guard = AccountLock::acquire(guardPath(projectFolder), guardTimeout);
  if (!guard) {
    return false;
  }
  const auto path = projectLockPath(projectFolder);
  const HolderReadResult read = readHolder(path);
  switch (read.status) {
  case HolderReadStatus::NotFound:
  case HolderReadStatus::Malformed:
    return true;
  case HolderReadStatus::ReadError:
    // Cannot tell whether the unreadable file still names `self`; retain
    // pending disk cleanup so a later release or destructor retries.
    return false;
  case HolderReadStatus::Valid:
    break;
  }
  if (read.holder == std::optional<ProjectLockHolder>(self)) {
    std::error_code ec;
    const bool removed = std::filesystem::remove(path, ec);
    if (ec) {
      return false;
    }
    if (!removed) {
      std::error_code existsEc;
      if (std::filesystem::exists(path, existsEc) || existsEc) {
        return false;
      }
    }
  }
  return true;
}

ProjectLockResult acquireProjectLockImpl(const std::filesystem::path& projectFolder, const ProjectLockHolder& self,
                                         const ProcessIdentityFn& identityOf,
                                         std::chrono::milliseconds guardTimeout) {
  auto guard = AccountLock::acquire(guardPath(projectFolder), guardTimeout);
  if (!guard) {
    return {ProjectLockOutcome::Failed, std::nullopt, "The project folder could not be locked."};
  }
  const HolderReadResult read = readHolder(projectLockPath(projectFolder));
  if (read.status == HolderReadStatus::ReadError) {
    return {ProjectLockOutcome::Failed, std::nullopt, "The project lock file could not be read."};
  }
  const auto& holder = read.holder;
  // No file, a malformed file, or a copied folder's lock: replace it.
  if (!holder || holder->projectId != self.projectId) {
    return writeHolder(projectFolder, self);
  }
  if (holder->host == self.host && holder->pid == self.pid && holder->startTime == self.startTime) {
    return {ProjectLockOutcome::Acquired, std::nullopt, {}};
  }
  if (holder->host != self.host) {
    return {ProjectLockOutcome::HeldOnOtherHost, holder, {}};
  }
  const ProcessIdentity running = identityOf(holder->pid);
  switch (running.status) {
  case ProcessIdentityStatus::ConfirmedDead:
    return writeHolder(projectFolder, self);
  case ProcessIdentityStatus::Indeterminate:
    return {ProjectLockOutcome::HeldOnThisHost, holder, {}};
  case ProcessIdentityStatus::Alive:
    // Missing start-time identity on either side is treated conservatively:
    // only two non-empty, differing start times prove PID reuse.
    if (holder->startTime.empty() || running.startTime.empty() || running.startTime == holder->startTime) {
      return {ProjectLockOutcome::HeldOnThisHost, holder, {}};
    }
    return writeHolder(projectFolder, self);
  }
  return {ProjectLockOutcome::HeldOnThisHost, holder, {}};
}

ProjectLockResult takeOverProjectLockImpl(const std::filesystem::path& projectFolder, const ProjectLockHolder& self,
                                          std::chrono::milliseconds guardTimeout) {
  auto guard = AccountLock::acquire(guardPath(projectFolder), guardTimeout);
  if (!guard) {
    return {ProjectLockOutcome::Failed, std::nullopt, "The project folder could not be locked."};
  }
  return writeHolder(projectFolder, self);
}

#if defined(__linux__)
std::string bootId() {
  std::ifstream in("/proc/sys/kernel/random/boot_id");
  std::string id;
  if (!std::getline(in, id) || in.bad()) {
    return {};
  }
  return id;
}
#endif

} // namespace

std::string serializeProjectLock(const ProjectLockHolder& holder) {
  const nlohmann::json json = {{"app", holder.app},
                               {"pid", holder.pid},
                               {"host", holder.host},
                               {"start_time", holder.startTime},
                               {"project_id", holder.projectId}};
  return json.dump(2) + "\n";
}

std::optional<ProjectLockHolder> parseProjectLock(std::string_view bytes) {
  const auto json = nlohmann::json::parse(bytes, nullptr, false);
  if (!json.is_object()) {
    return std::nullopt;
  }
  const auto text = [&](const char* key) -> std::optional<std::string> {
    const auto it = json.find(key);
    if (it == json.end() || !it->is_string()) {
      return std::nullopt;
    }
    return it->get<std::string>();
  };
  const auto pid = json.find("pid");
  const auto app = text("app");
  const auto host = text("host");
  const auto startTime = text("start_time");
  const auto projectId = text("project_id");
  if (pid == json.end() || !pid->is_number_integer() || !app || !host || !startTime || !projectId) {
    return std::nullopt;
  }
  return ProjectLockHolder{*app, pid->get<int64_t>(), *host, *startTime, *projectId};
}

ProcessIdentity probeProcessIdentity(int64_t pid) {
#ifdef _WIN32
  if (pid <= 0 || pid > std::numeric_limits<DWORD>::max()) {
    return {ProcessIdentityStatus::ConfirmedDead, {}};
  }
  HANDLE process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, static_cast<DWORD>(pid));
  if (process == nullptr) {
    const DWORD err = GetLastError();
    // Only ERROR_INVALID_PARAMETER establishes that no process with this PID
    // exists; ERROR_ACCESS_DENIED and transient resource errors are
    // indeterminate and must never classify a live owner as dead.
    if (err == ERROR_INVALID_PARAMETER) {
      return {ProcessIdentityStatus::ConfirmedDead, {}};
    }
    return {ProcessIdentityStatus::Indeterminate, {}};
  }
  DWORD exitCode = 0;
  FILETIME created{}, exited{}, kernel{}, user{};
  ProcessIdentity result{ProcessIdentityStatus::Indeterminate, {}};
  if (!GetExitCodeProcess(process, &exitCode)) {
    result = {ProcessIdentityStatus::Indeterminate, {}};
  } else if (exitCode != STILL_ACTIVE) {
    result = {ProcessIdentityStatus::ConfirmedDead, {}};
  } else if (GetProcessTimes(process, &created, &exited, &kernel, &user)) {
    const uint64_t ticks = (static_cast<uint64_t>(created.dwHighDateTime) << 32) | created.dwLowDateTime;
    result = {ProcessIdentityStatus::Alive, std::to_string(ticks)};
  } else {
    result = {ProcessIdentityStatus::Indeterminate, {}};
  }
  CloseHandle(process);
  return result;
#elif defined(__APPLE__)
  if (pid <= 0 || pid > std::numeric_limits<pid_t>::max()) {
    return {ProcessIdentityStatus::ConfirmedDead, {}};
  }
  kinfo_proc kp{};
  std::array<int, 4> mib{CTL_KERN, KERN_PROC, KERN_PROC_PID, static_cast<int>(pid)};
  size_t size = sizeof(kp);
  int sysctlErr = 0;
  if (::sysctl(mib.data(), static_cast<unsigned int>(mib.size()), &kp, &size, nullptr, 0) == 0) {
    if (size == sizeof(kp)) {
      if (kp.kp_proc.p_stat == SZOMB) {
        return {ProcessIdentityStatus::ConfirmedDead, {}};
      }
      return {ProcessIdentityStatus::Alive,
              std::to_string(kp.kp_proc.p_starttime.tv_sec) + "." + std::to_string(kp.kp_proc.p_starttime.tv_usec)};
    }
    if (size == 0) {
      return probePidExistence(pid) == PidExistence::ConfirmedDead
                 ? ProcessIdentity{ProcessIdentityStatus::ConfirmedDead, {}}
                 : ProcessIdentity{ProcessIdentityStatus::Indeterminate, {}};
    }
    // Truncated sysctl result: fall through to proc_pidinfo / conservative check.
  } else {
    sysctlErr = errno;
  }
  proc_bsdinfo info{};
  if (::proc_pidinfo(static_cast<int>(pid), PROC_PIDTBSDINFO, 0, &info, sizeof(info)) == sizeof(info)) {
    if (info.pbi_status == SZOMB) {
      return {ProcessIdentityStatus::ConfirmedDead, {}};
    }
    return {ProcessIdentityStatus::Alive,
            std::to_string(info.pbi_start_tvsec) + "." + std::to_string(info.pbi_start_tvusec)};
  }
  if (sysctlErr == ESRCH || probePidExistence(pid) == PidExistence::ConfirmedDead) {
    return {ProcessIdentityStatus::ConfirmedDead, {}};
  }
  return {ProcessIdentityStatus::Indeterminate, {}};
#elif defined(__linux__)
  if (probePidExistence(pid) == PidExistence::ConfirmedDead) {
    return {ProcessIdentityStatus::ConfirmedDead, {}};
  }
  const FileReadResult statFile = readWholeFileResult("/proc/" + std::to_string(pid) + "/stat", size_t{64} * 1024);
  if (statFile.status == FileReadStatus::NotFound) {
    return {ProcessIdentityStatus::ConfirmedDead, {}};
  }
  if (statFile.status != FileReadStatus::Ok) {
    return probePidExistence(pid) == PidExistence::ConfirmedDead
               ? ProcessIdentity{ProcessIdentityStatus::ConfirmedDead, {}}
               : ProcessIdentity{ProcessIdentityStatus::Indeterminate, {}};
  }
  const std::string& line = statFile.content;
  // The command name in parentheses may hold spaces, so fields are counted
  // from the last ')'. Field 3 is the state ('Z'/'X' are dead/zombie) and
  // field 22 (19 fields after state) is the start time.
  const auto close = line.rfind(')');
  if (close == std::string::npos) {
    return {ProcessIdentityStatus::Indeterminate, {}};
  }
  std::istringstream fields(line.substr(close + 1));
  std::string state;
  if (!(fields >> state)) {
    return {ProcessIdentityStatus::Indeterminate, {}};
  }
  if (state == "Z" || state == "X" || state == "x") {
    return {ProcessIdentityStatus::ConfirmedDead, {}};
  }
  std::string field;
  for (int i = 0; i < 19 && fields >> field; ++i) {
  }
  if (!fields || field.empty()) {
    return {ProcessIdentityStatus::Indeterminate, {}};
  }
  const std::string boot = bootId();
  if (boot.empty()) {
    return {ProcessIdentityStatus::Indeterminate, {}};
  }
  return {ProcessIdentityStatus::Alive, boot + ":" + field};
#else
  return probePidExistence(pid) == PidExistence::ConfirmedDead
             ? ProcessIdentity{ProcessIdentityStatus::ConfirmedDead, {}}
             : ProcessIdentity{ProcessIdentityStatus::Indeterminate, {}};
#endif
}

std::string currentHostName() {
#ifdef _WIN32
  char name[256] = {};
  DWORD size = sizeof(name);
  if (GetComputerNameExA(ComputerNameDnsHostname, name, &size)) {
    return std::string(name, size);
  }
  return {};
#else
  char name[256] = {};
  if (::gethostname(name, sizeof(name) - 1) != 0) {
    return {};
  }
  return name;
#endif
}

ProjectLockHolder currentProcessHolder(std::string_view app, std::string_view projectId) {
#ifdef _WIN32
  const int64_t pid = static_cast<int64_t>(GetCurrentProcessId());
#else
  const int64_t pid = static_cast<int64_t>(::getpid());
#endif
  const ProcessIdentity id = probeProcessIdentity(pid);
  const std::string startTime = id.status == ProcessIdentityStatus::Alive ? id.startTime : std::string();
  return ProjectLockHolder{std::string(app), pid, currentHostName(), startTime, std::string(projectId)};
}

std::filesystem::path projectLockPath(const std::filesystem::path& projectFolder) {
  return projectFolder / ".nodetool" / "open.lock";
}

ProjectLockResult acquireProjectLock(const std::filesystem::path& projectFolder, const ProjectLockHolder& self,
                                     const ProcessIdentityFn& identityOf) {
  return acquireProjectLockImpl(projectFolder, self, identityOf, kGuardTimeout);
}

ProjectLockResult takeOverProjectLock(const std::filesystem::path& projectFolder, const ProjectLockHolder& self) {
  return takeOverProjectLockImpl(projectFolder, self, kGuardTimeout);
}

void releaseProjectLock(const std::filesystem::path& projectFolder, const ProjectLockHolder& self) {
  (void)releaseProjectLockImpl(projectFolder, self, kGuardTimeout);
}

ProjectLocks::ProjectLocks(std::string app)
    : ProjectLocks(currentProcessHolder(app, ""), probeProcessIdentity, kDefaultProjectLockGuardTimeout) {}

ProjectLocks::ProjectLocks(ProjectLockHolder process, ProcessIdentityFn identityOf,
                           std::chrono::milliseconds guardTimeout)
    : identityOf_(std::move(identityOf)), process_(std::move(process)), guardTimeout_(guardTimeout) {}

ProjectLocks::~ProjectLocks() {
  std::set<Key> toRelease;
  {
    const std::lock_guard lock(mutex_);
    for (const auto& [k, held] : counts_) {
      if (held > 0) {
        toRelease.insert(k);
      }
    }
    for (const auto& k : pendingDiskRelease_) {
      toRelease.insert(k);
    }
    counts_.clear();
    pendingDiskRelease_.clear();
    keyEntries_.clear();
  }
  for (const auto& k : toRelease) {
    (void)releaseProjectLockImpl(k.first, self(k.second), guardTimeout_);
  }
}

ProjectLockHolder ProjectLocks::self(std::string_view projectId) const {
  ProjectLockHolder holder = process_;
  holder.projectId = std::string(projectId);
  return holder;
}

ProjectLocks::Key ProjectLocks::key(const std::filesystem::path& projectFolder, std::string_view projectId) {
  std::error_code ec;
  auto normal = std::filesystem::weakly_canonical(projectFolder, ec);
  if (ec) {
    normal = projectFolder.lexically_normal();
  }
  return {normal.string(), std::string(projectId)};
}

std::shared_ptr<std::mutex> ProjectLocks::enterKey(const Key& k) {
  const std::lock_guard lock(mutex_);
  auto& entry = keyEntries_[k];
  if (!entry.mutex) {
    entry.mutex = std::make_shared<std::mutex>();
  }
  ++entry.active;
  return entry.mutex;
}

void ProjectLocks::leaveKey(const Key& k) {
  const std::lock_guard lock(mutex_);
  const auto it = keyEntries_.find(k);
  if (it == keyEntries_.end()) {
    return;
  }
  if (--it->second.active == 0) {
    keyEntries_.erase(it);
  }
}

ProjectLockResult ProjectLocks::acquire(const std::filesystem::path& projectFolder, std::string_view projectId) {
  const auto k = key(projectFolder, projectId);
  const auto keyMutex = enterKey(k);
  ProjectLockResult result;
  {
    const std::lock_guard keyLock(*keyMutex);
    result = acquireProjectLockImpl(k.first, self(projectId), identityOf_, guardTimeout_);
    const std::lock_guard lock(mutex_);
    if (result.outcome == ProjectLockOutcome::Acquired) {
      pendingDiskRelease_.erase(k);
      ++counts_[k];
    } else if (result.outcome == ProjectLockOutcome::HeldOnThisHost ||
               result.outcome == ProjectLockOutcome::HeldOnOtherHost) {
      pendingDiskRelease_.erase(k);
    }
  }
  leaveKey(k);
  return result;
}

ProjectLockResult ProjectLocks::takeOver(const std::filesystem::path& projectFolder, std::string_view projectId) {
  const auto k = key(projectFolder, projectId);
  const auto keyMutex = enterKey(k);
  ProjectLockResult result;
  {
    const std::lock_guard keyLock(*keyMutex);
    result = takeOverProjectLockImpl(k.first, self(projectId), guardTimeout_);
    if (result.outcome == ProjectLockOutcome::Acquired) {
      const std::lock_guard lock(mutex_);
      pendingDiskRelease_.erase(k);
      ++counts_[k];
    }
  }
  leaveKey(k);
  return result;
}

void ProjectLocks::release(const std::filesystem::path& projectFolder, std::string_view projectId) {
  const auto k = key(projectFolder, projectId);
  const auto keyMutex = enterKey(k);
  {
    const std::lock_guard keyLock(*keyMutex);
    bool shouldUnlockDisk = false;
    {
      const std::lock_guard lock(mutex_);
      const auto it = counts_.find(k);
      if (it != counts_.end()) {
        if (it->second > 1) {
          --it->second;
        } else {
          // Consume the final logical reference immediately and record
          // pending disk cleanup separately so a failed disk release never
          // creates a phantom reference on a later acquire.
          counts_.erase(it);
          pendingDiskRelease_.insert(k);
          shouldUnlockDisk = true;
        }
      } else if (pendingDiskRelease_.contains(k)) {
        shouldUnlockDisk = true;
      }
    }
    if (shouldUnlockDisk && releaseProjectLockImpl(k.first, self(projectId), guardTimeout_)) {
      const std::lock_guard lock(mutex_);
      pendingDiskRelease_.erase(k);
    }
  }
  leaveKey(k);
}

} // namespace nodetool::account
