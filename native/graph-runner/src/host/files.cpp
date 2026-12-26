#include "host/platform_fs.h"
// `__host.files`: file access for node code, confined to the directories the
// embedder grants (HostOptions::workspaceDir read-write, readRoots
// read-only). guest/host/fs.mjs builds node:fs on it, and the guest
// workspace (context.workspace) uses it too. Relative paths resolve against
// the workspace, the run's working directory.
//
// Synchronous, for node:fs *Sync and for promise calls outside a run:
//
//   cwd()                            -> workspace directory, or ""
//   readFile(path)                   -> Uint8Array
//   writeFile(path, bytes, append, exclusive)
//                                    exclusive creates the file and fails
//                                    with EEXIST when it is there
//   stat(path, follow)               -> json {kind, size, mtimeMs, ctimeMs, birthtimeMs, mode}
//   readdir(path)                    -> json [[name, kind], ...], sorted by name
//   mkdir(path, recursive)           -> first directory created, or undefined
//   mkdtemp(prefix)                  -> private directory with a unique suffix
//   rm(path, recursive, force)       removes a file, or a directory with recursive
//   rmdir(path)                      removes an empty directory
//   rename(from, to) / copyFile(from, to)
//   realpath(path)                   -> canonical path
//   openRead(path, 'r'), readHandle(handle, length, pos), closeHandle(handle)
//                                    file handles on the worker, for
//                                    fs.promises.open outside a run
//
// Asynchronous, for node:fs/promises while a run is bound
// (docs/plans/graph-runner-async-host.md, sections 4.7 and 4.8). Each
// returns a promise and runs on the run's I/O lane:
//
//   bound()                          -> whether a run is bound, so the *Async
//                                       functions can be used
//   readFileAsync(path), writeFileAsync(path, bytes, append, exclusive),
//   statAsync(path, follow), readdirAsync(path), mkdirAsync(path, recursive),
//   mkdtempAsync(prefix), rmAsync(path, recursive, force), rmdirAsync(path),
//   unlinkAsync(path), renameAsync(from, to), copyFileAsync(from, to),
//   realpathAsync(path)              as their synchronous forms
//   openReadAsync(path, 'r')         -> opaque owner-scoped file handle
//   readHandleAsync(handle, length, pos) -> Uint8Array, null pos uses cursor
//   closeHandleAsync(handle)         closes after the reads already accepted
//
// A file handle is a ResourceControl (src/kernel/resource_control.h) that
// owns the descriptor: reads run one at a time in call order, close is a
// terminal barrier behind them, and run cleanup aborts every handle of the
// run. The descriptor is closed by the close operation or, after abort, when
// the lane's reaper destroys the handle's body.
//
// Errors are Node fs errors ("ENOENT: no such file or directory, open 'x'").
// A path outside the grants is EACCES.
#include "host/capabilities.h"
#include "host/file_jobs.h"
#include "host/files.h"
#include "host/paths.h"
#include "host/root_cache.h"
#include "host/unique_fd.h"
#include "kernel/async_jobs.h"
#include "kernel/job_inputs.h"
#include "nodetool/jobs/resource_control.h"

#include <nlohmann/json.hpp>

#include <algorithm>
#include <array>
#include <atomic>
#include <cctype>
#include <cerrno>
#include <cmath>
#include <cstdint>
#include <climits>
#include <cstdlib>
#include <cstring>
#include <fcntl.h>
#include <filesystem>
#include <memory>
#include <limits>
#include <optional>
#include <random>
#include <string_view>
#include <utility>
#ifdef __linux__
#include <sys/syscall.h>
#endif

using nodetool::jobs::JobCost;
using nodetool::jobs::JobExecutor;
using nodetool::jobs::JobOutcome;
using nodetool::jobs::ResourceBody;
using nodetool::jobs::ResourceControl;
using nodetool::jobs::ResourceOperation;

namespace gr::host {
namespace {

using Args = const std::vector<js::Value>&;

constexpr size_t kMaxHandleReadBytes = size_t(16) << 20;
constexpr size_t kMaxReadHandles = 64;
constexpr double kMaxSafeInteger = 9007199254740991.0;
// The buffer a streaming copy moves bytes through.
constexpr size_t kCopyChunk = size_t(256) << 10;
// Bytes an asynchronous write hands to write() between two stop checks.
constexpr size_t kWriteChunk = size_t(1) << 20;
// The deepest tree a recursive removal descends: it holds one directory
// descriptor per level.
constexpr size_t kMaxRemoveDepth = 128;

// One directory a recursive removal holds open while it works below it:
// the descriptor every entry operation is relative to, and the directory's
// name in its parent, for the final unlinkat.
//
// Thread affinity: the thread running the removal.
struct RemoveLevel {
  UniqueFd fd;
  std::array<char, NAME_MAX + 1> name{};
};

// The entries of one directory, read from its start into storage this object
// owns, so enumeration allocates nothing the removal did not reserve. On
// Linux it reads with getdents64 into a fixed buffer. Elsewhere it reads up
// to kNames names through a directory stream on a duplicate descriptor,
// closed before read() returns; kStreamBytes bounds that stream's buffer.
//
// Thread affinity: the thread running the removal.
class DirBatch {
public:
#ifdef __linux__
  static constexpr uint64_t kStreamBytes = 0;
#else
  // An assumed bound for the platform's fsapi::Dir buffer. It is unverified on
  // macOS: no test here runs on it, and its libc does not document the size.
  static constexpr uint64_t kStreamBytes = 64 * 1024;
#endif

  // Reads entries of `fd` from its start, "." and ".." left out. Zero means
  // the directory is empty. Calls `atPeak` once, while every byte the read
  // allocated is still live. Throws FsError naming `path`.
  template <class F>
  size_t read(int fd, const std::string& path, F atPeak) {
    if (fsapi::lseek(fd, 0, SEEK_SET) < 0) throwErrno(errno, "rm", path);
    count_ = 0;
#ifdef __linux__
    const long n = ::syscall(SYS_getdents64, fd, buffer_.data(), buffer_.size());
    if (n < 0) throwErrno(errno, "rm", path);
    for (long at = 0; at < n;) {
      uint16_t length = 0;
      std::memcpy(&length, buffer_.data() + at + kLengthOffset, sizeof length);
      const char* name = buffer_.data() + at + kNameOffset;
      if (std::strcmp(name, ".") != 0 && std::strcmp(name, "..") != 0) offsets_[count_++] = uint16_t(at);
      at += length;
    }
    atPeak();
#else
    UniqueFd copy(fsapi::dup(fd));
    if (!copy) throwErrno(errno, "rm", path);
    auto stream = fsapi::fdopendir(copy.get());
    if (!stream) {
      const int err = errno;
      throwErrno(err, "rm", path);
    }
    copy.release();
    while (count_ < kNames) {
      fsapi::Entry* e = fsapi::readdir(stream.get());
      if (!e) break;
      if (std::strcmp(e->d_name, ".") == 0 || std::strcmp(e->d_name, "..") == 0) continue;
      std::strncpy(names_[count_].data(), e->d_name, NAME_MAX);
      types_[count_++] = e->d_type;
    }
    // The stream is still open.
    atPeak();
#endif
    return count_;
  }
  const char* name(size_t i) const {
#ifdef __linux__
    return buffer_.data() + offsets_[i] + kNameOffset;
#else
    return names_[i].data();
#endif
  }
  // DT_DIR, DT_UNKNOWN or another d_type.
  unsigned char type(size_t i) const {
#ifdef __linux__
    return static_cast<unsigned char>(buffer_[offsets_[i] + kTypeOffset]);
#else
    return types_[i];
#endif
  }

private:
#ifdef __linux__
  // struct linux_dirent64: d_ino (8), d_off (8), d_reclen (2), d_type (1),
  // then the name. Records are at least 24 bytes.
  static constexpr size_t kBuffer = 8 * 1024;
  static constexpr size_t kLengthOffset = 16;
  static constexpr size_t kTypeOffset = 18;
  static constexpr size_t kNameOffset = 19;
  alignas(8) std::array<char, kBuffer> buffer_{};
  std::array<uint16_t, kBuffer / 24> offsets_{};
#else
  static constexpr size_t kNames = 64;
  std::array<std::array<char, NAME_MAX + 1>, kNames> names_{};
  std::array<unsigned char, kNames> types_{};
#endif
  size_t count_ = 0;
};

// The memory a recursive removal holds at most, its reserved workspace: one
// level per directory of the deepest tree, one batch with its stream, and
// the target's parent path and leaf.
constexpr uint64_t kRemoveWorkspaceBytes = kMaxRemoveDepth * sizeof(RemoveLevel) + sizeof(DirBatch) +
                                           DirBatch::kStreamBytes + 2 * (PATH_MAX + 1);

const char* kHoldsReserved = "it holds a .nodetool/ directory: NodeTool's own files or the folder of another project";

// Whether `name` is `.nodetool`, compared without case as host/paths.cpp
// compares a path segment.
bool reservedName(std::string_view name) {
  return name.size() == 9 && std::equal(name.begin(), name.end(), ".nodetool", [](char a, char b) {
           return std::tolower(static_cast<unsigned char>(a)) == b;
         });
}

// Looks for a `.nodetool` entry at any depth below one directory, before a
// recursive removal or a rename takes the tree, so a refused operation
// changes nothing. It walks as removeTree does: relative to directory
// descriptors it holds, never following a symlink, to at most
// kMaxRemoveDepth levels. Each level remembers where its reading stopped, so
// the walk returns to a directory after a subdirectory: on Linux the
// getdents64 offset of the next entry, elsewhere the number of entries read,
// where the directory is read again from its start. Its memory is
// kScanWorkspaceBytes.
//
// Thread affinity: the thread running the operation.
class ReservedScan {
  struct Level {
    UniqueFd fd;
    uint64_t next = 0;
  };

public:
  static constexpr size_t kLevelBytes = sizeof(Level);

  // Whether the directory `fd` holds `.nodetool` at any depth. Throws FsError
  // naming `path` for `syscall`.
  bool holdsReserved(UniqueFd fd, const std::string& path, const char* syscall) {
    levels_.clear();
    levels_.reserve(kMaxRemoveDepth);
    levels_.push_back(Level{std::move(fd), 0});
    while (!levels_.empty()) {
      const int dir = levels_.back().fd.get();
#ifdef __linux__
      if (fsapi::lseek(dir, off_t(levels_.back().next), SEEK_SET) < 0) throwErrno(errno, syscall, path);
      const long n = ::syscall(SYS_getdents64, dir, buffer_.data(), buffer_.size());
      if (n < 0) throwErrno(errno, syscall, path);
      if (n == 0) {
        levels_.pop_back();
        continue;
      }
      for (long at = 0; at < n;) {
        // struct linux_dirent64: d_ino (8), d_off (8), d_reclen (2), d_type (1), name.
        uint16_t length = 0;
        int64_t next = 0;
        std::memcpy(&length, buffer_.data() + at + 16, sizeof length);
        std::memcpy(&next, buffer_.data() + at + 8, sizeof next);
        const auto type = static_cast<unsigned char>(buffer_[size_t(at) + 18]);
        const char* name = buffer_.data() + at + 19;
        at += length;
        levels_.back().next = uint64_t(next);
        if (std::strcmp(name, ".") == 0 || std::strcmp(name, "..") == 0) continue;
        if (reservedName(name)) return true;
        if (directory(dir, name, type, path, syscall)) {
          descend(dir, name, path, syscall);
          break;
        }
      }
#else
      if (fsapi::lseek(dir, 0, SEEK_SET) < 0) throwErrno(errno, syscall, path);
      UniqueFd copy(fsapi::dup(dir));
      if (!copy) throwErrno(errno, syscall, path);
      auto stream = fsapi::fdopendir(copy.get());
      if (!stream) {
        const int err = errno;
        throwErrno(err, syscall, path);
      }
      copy.release();
      uint64_t seen = 0;
      bool descended = false;
      while (fsapi::Entry* e = fsapi::readdir(stream.get())) {
        if (seen++ < levels_.back().next) continue;
        levels_.back().next = seen;
        if (std::strcmp(e->d_name, ".") == 0 || std::strcmp(e->d_name, "..") == 0) continue;
        if (reservedName(e->d_name)) return true;
        if (directory(dir, e->d_name, e->d_type, path, syscall)) {
          descend(dir, e->d_name, path, syscall);
          descended = true;
          break;
        }
      }
      if (!descended) levels_.pop_back();
#endif
    }
    return false;
  }

private:
  static bool directory(int at, const char* name, unsigned char type, const std::string& path, const char* syscall) {
    if (type != DT_UNKNOWN) return type == DT_DIR;
    fsapi::FileStat st {};
    if (fsapi::fstatat(at, name, &st, AT_SYMLINK_NOFOLLOW) != 0) {
      if (errno == ENOENT) return false;
      throwErrno(errno, syscall, path);
    }
    return S_ISDIR(st.st_mode);
  }

  void descend(int at, const char* name, const std::string& path, const char* syscall) {
    if (levels_.size() >= kMaxRemoveDepth) {
      throw FsError("ENAMETOOLONG", syscall, path,
                    "the tree is more than " + std::to_string(kMaxRemoveDepth) + " directories deep");
    }
    UniqueFd fd(fsapi::openat(at, name, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC));
    if (!fd) throwErrno(errno, syscall, path);
    levels_.push_back(Level{std::move(fd), 0});
  }

  std::vector<Level> levels_;
#ifdef __linux__
  alignas(8) std::array<char, 8 * 1024> buffer_{};
#endif
};

// The memory a scan holds at most. It ends before the removal starts, so the
// removal's reservation covers it.
constexpr uint64_t kScanWorkspaceBytes = kMaxRemoveDepth * ReservedScan::kLevelBytes + sizeof(ReservedScan) +
                                         DirBatch::kStreamBytes + 2 * (PATH_MAX + 1);
static_assert(kScanWorkspaceBytes <= kRemoveWorkspaceBytes);

// The engine's FileJobHooks, kept as host state until installFiles reads them.
constexpr const char* kHooksState = "gr.fileJobHooks";
struct HooksState final : js::NativePayload {
  explicit HooksState(FileJobHooks h) : hooks(std::move(h)) {}
  const FileJobHooks hooks;
};

size_t safeInteger(js::Engine &e, const js::Value &value, const char *name) {
  if (!e.isNumber(value))
    throw std::runtime_error(std::string(name) +
                             " must be a nonnegative safe integer");
  const double number = e.toNumber(value);
  if (!std::isfinite(number) || number < 0 || number > kMaxSafeInteger ||
      std::floor(number) != number) {
    throw std::runtime_error(std::string(name) +
                             " must be a nonnegative safe integer");
  }
  return static_cast<size_t>(number);
}

std::string kindOf(fsapi::Mode mode) {
  if (S_ISREG(mode)) return "file";
  if (S_ISDIR(mode)) return "directory";
  if (S_ISLNK(mode)) return "symlink";
  return "other";
}

double ms(const struct timespec& t) { return double(t.tv_sec) * 1000.0 + double(t.tv_nsec) / 1e6; }

#ifdef __APPLE__
const struct timespec& mtimeOf(const fsapi::FileStat& st) { return st.st_mtimespec; }
const struct timespec& ctimeOf(const fsapi::FileStat& st) { return st.st_ctimespec; }
#else
const struct timespec& mtimeOf(const fsapi::FileStat& st) { return st.st_mtim; }
const struct timespec& ctimeOf(const fsapi::FileStat& st) { return st.st_ctim; }
#endif

// write() retried on EINTR until every byte is written. Throws FsError.
void writeAll(int fd, const uint8_t* data, size_t size, const std::string& path) {
  size_t off = 0;
  while (off < size) {
    fsapi::Count n = fsapi::write(fd, data + off, size - off);
    if (n < 0) {
      if (errno == EINTR) continue;
      throwErrno(errno, "write", path);
    }
    off += size_t(n);
  }
}

uint64_t randomTempTag() {
  std::random_device rd;
  const uint64_t hi = rd();
  const uint64_t lo = rd();
  return (hi << 32U) ^ lo;
}

std::string unpredictableTempName(uint64_t instanceTag, std::atomic<uint64_t>& seq) {
  std::random_device rd;
  std::array<uint32_t, 4> words{rd(), rd(), rd(), rd()};
  const uint64_t counter = seq.fetch_add(1, std::memory_order_relaxed);
  words[0] ^= static_cast<uint32_t>(instanceTag);
  words[1] ^= static_cast<uint32_t>(instanceTag >> 32U);
  words[2] ^= static_cast<uint32_t>(counter);
  words[3] ^= static_cast<uint32_t>(counter >> 32U);
  static constexpr char kHex[] = "0123456789abcdef";
  std::string out = ".tmp-" + std::to_string(fsapi::getpid()) + "-";
  out.reserve(out.size() + 32);
  for (uint32_t w : words) {
    for (unsigned nibble = 0; nibble < 8U; ++nibble) {
      out.push_back(kHex[(w >> (28U - nibble * 4U)) & 0xFU]);
    }
  }
  return out;
}

bool sameFileIdentity(const fsapi::FileStat& a, const fsapi::FileStat& b) noexcept {
  return a.st_dev == b.st_dev && a.st_ino == b.st_ino;
}

// Inspects an existing target entry inside its held parent directory without
// following symlinks. Refuses directories, symlinks, non-regular files, and
// hard-linked files. When `verifyWriteAccess` is true and the existing target
// is not the same inode as `sameSourceStat`, also opens the target with
// O_WRONLY | O_NOFOLLOW (without O_TRUNC) so read-only targets (e.g. 0444 or
// Windows FILE_ATTRIBUTE_READONLY) are refused instead of bypassed via rename.
// Returns true when an existing regular file was found, filling `outStat` if
// provided.
bool checkOverwriteTarget(int parentFd, const std::string& leaf, const std::string& path,
                          const char* syscall, fsapi::FileStat* outStat = nullptr,
                          bool verifyWriteAccess = true,
                          const fsapi::FileStat* sameSourceStat = nullptr) {
  fsapi::FileStat st {};
  if (fsapi::fstatat(parentFd, leaf.c_str(), &st, AT_SYMLINK_NOFOLLOW) != 0) {
    if (errno == ENOENT) return false;
    throwErrno(errno, syscall, path);
  }
  if (S_ISDIR(st.st_mode)) throw FsError("EISDIR", syscall, path);
  if (S_ISLNK(st.st_mode)) throwErrno(ELOOP, syscall, path);
  if (!S_ISREG(st.st_mode)) throw FsError("EACCES", syscall, path, "not a regular file");
  if (st.st_nlink > 1) throw FsError("EACCES", syscall, path, "hard-linked file");
  if (sameSourceStat != nullptr && sameFileIdentity(*sameSourceStat, st)) {
    if (outStat != nullptr) *outStat = st;
    return true;
  }
  if (verifyWriteAccess) {
    UniqueFd existing(fsapi::openat(parentFd, leaf.c_str(), O_WRONLY | O_NOFOLLOW | O_CLOEXEC | O_NONBLOCK));
    if (!existing) {
      if (errno == ENOENT) return false;
      throwErrno(errno, syscall, path);
    }
    if (fsapi::fstat(existing.get(), &st) != 0) throwErrno(errno, "fstat", path);
    if (S_ISDIR(st.st_mode)) throw FsError("EISDIR", syscall, path);
    if (!S_ISREG(st.st_mode)) throw FsError("EACCES", syscall, path, "not a regular file");
    if (st.st_nlink > 1) throw FsError("EACCES", syscall, path, "hard-linked file");
#ifndef _WIN32
    // Reject explicitly read-only files even under root / CAP_DAC_OVERRIDE.
    if ((st.st_mode & 0222u) == 0u) throw FsError("EACCES", syscall, path, "read-only file");
#endif
  }
  if (outStat != nullptr) *outStat = st;
  return true;
}

// Opens `targetDir` by anchoring to the canonical granted `rootDir` and walking
// each relative component with O_DIRECTORY | O_NOFOLLOW, eliminating ancestor
// symlink TOCTOU races between confinement and open.
UniqueFd openDirectoryBelowRoot(const std::string& rootDir, const std::string& targetDir,
                                const std::string& path, const char* syscall) {
  if (rootDir.empty() || !isWithin(rootDir, targetDir)) {
    throw FsError("EACCES", syscall, path);
  }
  UniqueFd dir(fsapi::open(rootDir.c_str(), O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC));
  if (!dir) throwErrno(errno, syscall, path);
  if (targetDir == rootDir) return dir;

  std::string_view rel(targetDir);
  rel.remove_prefix(rootDir.size());
  while (!rel.empty() && rel.front() == '/') rel.remove_prefix(1);
  while (!rel.empty()) {
    const size_t slash = rel.find('/');
    const std::string_view part = slash == std::string_view::npos ? rel : rel.substr(0, slash);
    if (slash == std::string_view::npos) rel = {};
    else rel.remove_prefix(slash + 1);
    if (part.empty()) continue;
    if (part == "." || part == "..") throw FsError("EACCES", syscall, path);
    const std::string comp(part);
    UniqueFd next(fsapi::openat(dir.get(), comp.c_str(), O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC));
    if (!next) {
      int err = errno;
      // macOS returns ENOTDIR (instead of Linux's ELOOP) when O_DIRECTORY and
      // O_NOFOLLOW meet a symlink to a directory; normalize to ELOOP.
      if (err == ENOTDIR) {
        fsapi::FileStat st {};
        if (fsapi::fstatat(dir.get(), comp.c_str(), &st, AT_SYMLINK_NOFOLLOW) == 0 && S_ISLNK(st.st_mode)) {
          err = ELOOP;
        }
      }
      throwErrno(err, syscall, path);
    }
    dir = std::move(next);
  }
  return dir;
}

// A target's confined parent directory descriptor and leaf name, for atomic
// sibling temp-file replacement.
//
// Thread affinity: the thread running the write or copy operation.
struct WriteParent {
  UniqueFd dir;
  std::string leaf;
};

// Opens the confined parent directory of `resolved.real` component-by-component
// from `resolved.root->dir` with O_DIRECTORY | O_NOFOLLOW, and extracts its
// leaf name. Refuses a granted root itself or an empty/dot leaf with EISDIR.
WriteParent openWriteParent(const Resolved& resolved, const std::string& path, const char* syscall) {
  if (resolved.root == nullptr) {
    throw FsError("EACCES", syscall, path);
  }
  if (resolved.real == resolved.root->dir) {
    throw FsError("EISDIR", syscall, path);
  }
  const auto slash = resolved.real.rfind('/');
  const std::string leaf = slash == std::string::npos ? resolved.real : resolved.real.substr(slash + 1);
  if (leaf.empty() || leaf == "." || leaf == "..") {
    throw FsError("EISDIR", syscall, path);
  }
  UniqueFd dir = openDirectoryBelowRoot(resolved.root->dir, parentOf(resolved.real), path, syscall);
  return {std::move(dir), leaf};
}

// Exclusive temporary file created inside a private 0700 staging subdirectory
// under a held parent directory descriptor for atomic file replacement.
//
// - Unpredictable 128-bit random staging directory name inside `parent_`
// - Private 0700 staging directory + 0600 staged file inode on POSIX
// - Preserves existing target mode on overwrite (never widens 0600 or strips
//   exec bits) and applies 0644 & ~umask only to newly created files
// - Verifies staged inode identity (dev + ino) via fstat/fstatat before
//   publication and cleanup; uses handle-based rename on Windows
//
// Thread affinity: the thread running the write or copy operation.
// Ownership: unique to its caller's stack frame.
class StagedFile {
public:
  StagedFile(UniqueFd parent, std::string leaf, std::string path, uint64_t instanceTag,
             std::atomic<uint64_t>& seq, bool targetExisted, const fsapi::FileStat& targetStat,
             const FileJobHooks* hooks = nullptr)
      : parent_(std::move(parent)),
        leaf_(std::move(leaf)),
        path_(std::move(path)),
        initialTargetExisted_(targetExisted),
        initialTargetMode_(targetExisted ? (targetStat.st_mode & 0777u) : 0u) {
    auto injectedError = [hooks](std::string_view point) -> int {
      return hooks && hooks->failErrno ? hooks->failErrno(point) : 0;
    };
    for (int attempt = 0; !stageDir_; ++attempt) {
      std::string dirName = unpredictableTempName(instanceTag, seq);
      if (fsapi::mkdirat(parent_.get(), dirName.c_str(), 0700) == 0) {
        stageDirName_ = std::move(dirName);
        stageDir_ = UniqueFd(fsapi::openat(parent_.get(), stageDirName_.c_str(),
                                           O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC));
        if (!stageDir_) {
          const int err = errno;
          discard();
          throwErrno(err, "open", path_);
        }
        const int fstatDirErr = injectedError("stage:fstat_dir");
        if (fstatDirErr != 0 || fsapi::fstat(stageDir_.get(), &stageDirStat_) != 0) {
          const int err = fstatDirErr != 0 ? fstatDirErr : errno;
          discard();
          throwErrno(err, "fstat", path_);
        }
        hasStageDirIdentity_ = true;
      } else if (errno != EEXIST || attempt >= 100) {
        throwErrno(errno, "open", path_);
      }
    }

#ifdef _WIN32
    file_ = UniqueFd(fsapi::openStagedWrite(stageDir_.get(), kDataName));
    if (!file_) {
      const int err = errno;
      discard();
      throwErrno(err, "open", path_);
    }
    hasData_ = true;
    const int fstatDataErr = injectedError("stage:fstat_data");
    if (fstatDataErr != 0 || fsapi::fstat(file_.get(), &stagedStat_) != 0) {
      const int err = fstatDataErr != 0 ? fstatDataErr : errno;
      discard();
      throwErrno(err, "fstat", path_);
    }
    hasDataIdentity_ = true;
#else
    // For a new target, open inside our private 0700 staging directory with
    // mode 0644 so the kernel computes `0644 & ~umask` race-free without
    // touching process-global umask(), record that mode, and immediately
    // narrow the staged inode itself to 0600 during staging.
    const fsapi::Mode createMode = targetExisted ? 0600 : 0644;
    file_ = UniqueFd(fsapi::openat(stageDir_.get(), kDataName,
                                   O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, createMode));
    if (!file_) {
      const int err = errno;
      discard();
      throwErrno(err, "open", path_);
    }
    hasData_ = true;
    const int fstatDataErr = injectedError("stage:fstat_data");
    if (fstatDataErr != 0 || fsapi::fstat(file_.get(), &stagedStat_) != 0) {
      const int err = fstatDataErr != 0 ? fstatDataErr : errno;
      discard();
      throwErrno(err, "fstat", path_);
    }
    hasDataIdentity_ = true;
    if (!targetExisted) {
      defaultNewMode_ = stagedStat_.st_mode & 0777u;
      if (fsapi::fchmod(file_.get(), 0600) != 0) {
        const int err = errno;
        discard();
        throwErrno(err, "chmod", path_);
      }
    }
#endif
  }
  StagedFile(const StagedFile&) = delete;
  StagedFile& operator=(const StagedFile&) = delete;
  ~StagedFile() { discard(); }

  int fd() const { return file_.get(); }

  // Re-checks destination safety and write permission inside the held parent
  // directory, verifies staged entry identity, applies the final POSIX mode,
  // and atomically swaps the staged file onto `leaf_`.
  void commit() {
    fsapi::FileStat finalTargetStat {};
    const bool finalExists = checkOverwriteTarget(parent_.get(), leaf_, path_, "open", &finalTargetStat,
                                                  /*verifyWriteAccess=*/true);
    verifyStagedEntry("rename");

#ifdef _WIN32
    (void)finalExists;
    (void)finalTargetStat;
    if (fsapi::renameHandleAt(file_.get(), parent_.get(), leaf_.c_str()) != 0) {
      throwErrno(errno, "rename", path_);
    }
    hasData_ = false;
    hasDataIdentity_ = false;
    if (const int err = file_.close(); err != 0) throwErrno(err, "close", path_);
    removeStageDirIfOwned();
#else
    const fsapi::Mode finalMode =
        finalExists ? (finalTargetStat.st_mode & 0777u)
                    : (initialTargetExisted_ ? initialTargetMode_ : defaultNewMode_);
    if (fsapi::fchmod(file_.get(), finalMode) != 0) {
      throwErrno(errno, "chmod", path_);
    }
    if (const int err = file_.close(); err != 0) throwErrno(err, "close", path_);
    verifyStagedEntry("rename");
    if (fsapi::renameat(stageDir_.get(), kDataName, parent_.get(), leaf_.c_str()) != 0) {
      throwErrno(errno, "rename", path_);
    }
    hasData_ = false;
    hasDataIdentity_ = false;
    removeStageDirIfOwned();
#endif
  }

  // Closes and removes only the staged file and staging directory owned by
  // this instance. Once initial fstat() has captured dev/ino, identity is
  // verified before every unlink; if creation succeeded exclusively but
  // initial metadata capture failed before identity could be recorded, the
  // newly created entry is still unlinked immediately.
  void discard() {
    file_.reset();
    if (hasData_ && stageDir_) {
      if (hasDataIdentity_) {
        fsapi::FileStat entryStat {};
        if (fsapi::fstatat(stageDir_.get(), kDataName, &entryStat, AT_SYMLINK_NOFOLLOW) == 0 &&
            sameFileIdentity(entryStat, stagedStat_)) {
          (void)fsapi::unlinkat(stageDir_.get(), kDataName, 0);
        }
      } else {
        (void)fsapi::unlinkat(stageDir_.get(), kDataName, 0);
      }
      hasData_ = false;
      hasDataIdentity_ = false;
    }
    removeStageDirIfOwned();
  }

private:
  static constexpr const char* kDataName = "data";

  void verifyStagedEntry(const char* syscall) const {
    if (!hasDataIdentity_) {
      throw FsError("EACCES", syscall, path_, "staged file identity unavailable");
    }
    fsapi::FileStat entryStat {};
    if (fsapi::fstatat(stageDir_.get(), kDataName, &entryStat, AT_SYMLINK_NOFOLLOW) != 0 ||
        !sameFileIdentity(entryStat, stagedStat_)) {
      throw FsError("EACCES", syscall, path_, "staged file was replaced");
    }
  }

  void removeStageDirIfOwned() {
    stageDir_.reset();
    if (!stageDirName_.empty()) {
      if (hasStageDirIdentity_) {
        fsapi::FileStat dirStat {};
        if (fsapi::fstatat(parent_.get(), stageDirName_.c_str(), &dirStat, AT_SYMLINK_NOFOLLOW) == 0 &&
            sameFileIdentity(dirStat, stageDirStat_)) {
          (void)fsapi::unlinkat(parent_.get(), stageDirName_.c_str(), AT_REMOVEDIR);
        }
      } else {
        (void)fsapi::unlinkat(parent_.get(), stageDirName_.c_str(), AT_REMOVEDIR);
      }
      stageDirName_.clear();
      hasStageDirIdentity_ = false;
    }
  }

  UniqueFd parent_;
  UniqueFd stageDir_;
  UniqueFd file_;
  std::string leaf_;
  std::string path_;
  std::string stageDirName_;
  fsapi::FileStat stageDirStat_ {};
  fsapi::FileStat stagedStat_ {};
  bool hasStageDirIdentity_ = false;
  bool hasData_ = false;
  bool hasDataIdentity_ = false;
  bool initialTargetExisted_ = false;
  fsapi::Mode initialTargetMode_ = 0600;
  fsapi::Mode defaultNewMode_ = 0600;
};

// Owning resolution bundle keeping the RootCache snapshot alive as long as
// `resolved.root` can be dereferenced.
//
// Thread affinity: caller's stack frame only.
struct ResolvedWithRoots {
  RootCache::Roots roots;
  Resolved resolved;
};

// Owning entry resolution bundle keeping the RootCache snapshot alive as long
// as `entry.root` can be dereferenced.
//
// Thread affinity: caller's stack frame only.
struct ResolvedEntryWithRoots {
  RootCache::Roots roots;
  ResolvedEntry entry;
};

// What the embedder granted: the confined roots and the working directory.
// Every operation is a const function of them.
//
// Thread affinity: thread-safe. It is immutable after installFiles() built
// it, except for the roots (which RootCache guards) and `tempSeq` (atomic).
// The synchronous host functions use it on the worker, and the jobs of the
// asynchronous ones on the I/O lane.
struct FileGrants {
  // The one accessor of the roots: the fixed ones plus the embedder's dynamic
  // folders as they are now (D13). An operation takes them once.
  std::unique_ptr<RootCache> rootCache;
  std::string cwd;
  // Test seams. Production has none.
  FileJobHooks hooks;
  // Per-instance random tag and atomic sequence for unique sibling temp files
  // without process-global mutable state (native/AGENTS.md rule 14).
  uint64_t tempInstance = randomTempTag();
  mutable std::atomic<uint64_t> tempSeq{0};

  void hook(std::string_view point, uint64_t value) const {
    if (hooks.at) hooks.at(point, value);
  }

  RootCache::Roots roots() const { return rootCache->current(); }

  ResolvedWithRoots resolve(const std::string& path, Access access, const std::string& syscall) const {
    RootCache::Roots current = roots();
    Resolved resolved = confine(*current, cwd, path, access, syscall);
    return {std::move(current), std::move(resolved)};
  }

  ResolvedEntryWithRoots resolveEntry(const std::string& path, const std::string& syscall) const {
    RootCache::Roots current = roots();
    ResolvedEntry entry = confineEntry(*current, cwd, path, syscall);
    return {std::move(current), std::move(entry)};
  }

  OpenedFile openRead(const std::string& path) const {
    return openRegularFile(resolve(path, Access::Read, "open").resolved.real, path);
  }

  std::vector<uint8_t> readFile(const std::string& path) const {
    OpenedFile file = openRead(path);
    std::vector<uint8_t> out;
    out.reserve(size_t(file.size));
    uint8_t buf[65536];
    for (;;) {
      fsapi::Count n = fsapi::read(file.fd.get(), buf, sizeof buf);
      if (n < 0) {
        if (errno == EINTR) continue;
        throwErrno(errno, "read", path);
      }
      if (n == 0) break;
      out.insert(out.end(), buf, buf + n);
      if (out.size() > kMaxReadBytes) throw FsError("EFBIG", "read", path);
    }
    return out;
  }

  // Writes `data` in chunks of kWriteChunk, checking `stop` before each.
  // Overwrites (`!append && !exclusive`) stage into a private 0700 staging
  // subdirectory inside the root-traversed parent directory and atomically
  // replace the target, preserving existing permissions and refusing read-only
  // targets without truncation. On error or cancellation, staged files are
  // discarded so concurrent readers never see an empty, truncated, or torn
  // file. Append and exclusive writes open the target directly; with
  // `exclusive` the open creates the file or fails with EEXIST, so a file that
  // is already there is never replaced. Returns false when `stop` ended the
  // write early.
  bool writeFile(const std::string& path, const std::vector<uint8_t>& data, bool append,
                 const std::stop_token& stop = {}, bool exclusive = false) const {
    const ResolvedWithRoots r = resolve(path, Access::Write, "open");
    hook("write:resolved", 0);
    if (!append && !exclusive) {
      WriteParent parent = openWriteParent(r.resolved, path, "open");
      fsapi::FileStat existingStat {};
      const bool targetExists = checkOverwriteTarget(parent.dir.get(), parent.leaf, path, "open", &existingStat,
                                                     /*verifyWriteAccess=*/true);
      if (stop.stop_requested()) return false;
      StagedFile staged(std::move(parent.dir), std::move(parent.leaf), path, tempInstance, tempSeq,
                        targetExists, existingStat, &hooks);
      size_t written = 0;
      while (written < data.size()) {
        if (stop.stop_requested()) return false;
        const size_t chunk = std::min(kWriteChunk, data.size() - written);
        writeAll(staged.fd(), data.data() + written, chunk, path);
        written += chunk;
        hook("write:chunk", written);
      }
      if (stop.stop_requested()) return false;
      staged.commit();
      return true;
    }
    // Opened without O_TRUNC: a hard-linked file is refused before any of
    // its content is modified.
    int flags = O_WRONLY | O_CREAT | O_NOFOLLOW | O_CLOEXEC | (exclusive ? O_EXCL : O_APPEND);
    UniqueFd f(fsapi::open(r.resolved.real.c_str(), flags, 0644));
    if (!f) throwErrno(errno, "open", path);
    fsapi::FileStat st {};
    if (fsapi::fstat(f.get(), &st) != 0) throwErrno(errno, "fstat", path);
    if (st.st_nlink > 1) throw FsError("EACCES", "open", path, "hard-linked file");
    size_t written = 0;
    while (written < data.size()) {
      if (stop.stop_requested()) return false;
      const size_t chunk = std::min(kWriteChunk, data.size() - written);
      writeAll(f.get(), data.data() + written, chunk, path);
      written += chunk;
      hook("write:chunk", written);
    }
    return true;
  }

  nlohmann::json stat(const std::string& path, bool follow) const {
    const char* syscall = follow ? "stat" : "lstat";
    std::string target;
    if (follow) {
      target = resolve(path, Access::Read, syscall).resolved.real;
    } else {
      // lstat looks at the link itself: confine its parent, keep the leaf.
      ResolvedWithRoots parent = resolve(path, Access::Read, syscall);
      (void)parent;
      std::string absolute = std::filesystem::u8path(path).is_absolute() ? path : cwd + "/" + path;
      target = lexicalNormalize(absolute);
    }
    fsapi::FileStat st {};
    int rc = follow ? fsapi::stat(target.c_str(), &st) : fsapi::lstat(target.c_str(), &st);
    if (rc != 0) throwErrno(errno, syscall, path);
    return {{"kind", kindOf(st.st_mode)},
            {"size", double(st.st_size)},
            {"mode", int(st.st_mode)},
            {"mtimeMs", ms(mtimeOf(st))},
            {"ctimeMs", ms(ctimeOf(st))},
            {"birthtimeMs", ms(ctimeOf(st))}};
  }

  // Whether `path` names an existing directory inside a granted root that
  // holds a `.nodetool` subdirectory (nested project folder). Confines `path`
  // itself without granting access to entries inside `.nodetool/` (ASTRA-R3-GR-13).
  // Propagates enumeration and unexpected metadata failures instead of turning
  // indeterminate ownership into `false` (ASTRA-R4-GR-9).
  bool isNestedFolder(const std::string& path) const {
    auto injectedError = [this](std::string_view point) -> int {
      return hooks.failErrno ? hooks.failErrno(point) : 0;
    };
    std::string real;
    try {
      real = resolve(path, Access::Read, "stat").resolved.real;
    } catch (const FsError& err) {
      if (err.code == "ENOENT" || err.code == "ENOTDIR") return false;
      throw;
    }
    auto dir = fsapi::opendir(real.c_str());
    if (!dir) {
      if (errno == ENOENT || errno == ENOTDIR) return false;
      throwErrno(errno, "stat", path);
    }
    const int dfd = fsapi::dirfd(dir.get());
    if (dfd < 0) throwErrno(errno, "stat", path);
    for (;;) {
      if (const int injected = injectedError("isNestedFolder:readdir"); injected != 0) {
        throwErrno(injected, "scandir", path);
      }
      errno = 0;
      fsapi::Entry* entry = fsapi::readdir(dir.get());
      if (entry == nullptr) {
        if (errno != 0) throwErrno(errno, "scandir", path);
        break;
      }
      if (!reservedName(entry->d_name)) continue;
      if (const int injected = injectedError("isNestedFolder:fstatat"); injected != 0) {
        throwErrno(injected, "stat", path);
      }
      fsapi::FileStat st {};
      if (fsapi::fstatat(dfd, entry->d_name, &st, 0) != 0) {
        if (errno == ENOENT || errno == ENOTDIR) continue;
        throwErrno(errno, "stat", path);
      }
      if (S_ISDIR(st.st_mode)) return true;
    }
    return false;
  }

  // `cap` bounds the JSON the listing may produce: the entries are counted
  // as they are read, so a larger directory fails before it is held.
  nlohmann::json readdir(const std::string& path, uint64_t cap = UINT64_MAX) const {
    const ResolvedWithRoots r = resolve(path, Access::Read, "scandir");
    auto dir = fsapi::opendir(r.resolved.real.c_str());
    if (!dir) throwErrno(errno, "scandir", path);
    std::vector<std::pair<std::string, std::string>> entries;
    uint64_t bytes = 2;
    while (fsapi::Entry* e = fsapi::readdir(dir.get())) {
      std::string name = e->d_name;
      if (name == "." || name == "..") continue;
      fsapi::FileStat st {};
      std::string kind = "other";
      if (fsapi::fstatat(fsapi::dirfd(dir.get()), e->d_name, &st, AT_SYMLINK_NOFOLLOW) == 0) {
        kind = kindOf(st.st_mode);
      }
      // A name escapes to at most six bytes per byte, with quotes and kind.
      bytes += name.size() * 6 + kind.size() + 8;
      if (bytes > cap) throw FsError("EFBIG", "scandir", path, "the directory listing is too large");
      entries.emplace_back(name, kind);
    }
    std::sort(entries.begin(), entries.end());
    nlohmann::json out = nlohmann::json::array();
    for (auto& [name, kind] : entries) out.push_back({name, kind});
    return out;
  }

  std::optional<std::string> mkdir(const std::string& path, bool recursive) const {
    const ResolvedWithRoots r = resolve(path, recursive ? Access::WriteAny : Access::Write, "mkdir");
    if (r.resolved.exists) {
      fsapi::FileStat st {};
      if (recursive && fsapi::stat(r.resolved.real.c_str(), &st) == 0 && S_ISDIR(st.st_mode)) return std::nullopt;
      throw FsError("EEXIST", "mkdir", path);
    }
    // Create each missing component below the existing ancestor.
    std::optional<std::string> first;
    std::string current;
    size_t i = std::filesystem::u8path(r.resolved.real).root_path().generic_string().size() - 1;
    const std::string& target = r.resolved.real;
    while (i < target.size()) {
      size_t j = target.find('/', i + 1);
      if (j == std::string::npos) j = target.size();
      current = target.substr(0, j);
      i = j;
      fsapi::FileStat st {};
      if (fsapi::lstat(current.c_str(), &st) == 0) {
        if (!S_ISDIR(st.st_mode)) throw FsError(S_ISLNK(st.st_mode) ? "EACCES" : "ENOTDIR", "mkdir", path);
        continue;
      }
      if (fsapi::mkdir(current.c_str(), 0755) != 0 && errno != EEXIST) throwErrno(errno, "mkdir", path);
      if (!first) first = current;
    }
    return first;
  }

  std::string mkdtemp(const std::string& prefix) const {
    if (prefix.find('\0') != std::string::npos) throw FsError("EINVAL", "mkdtemp", prefix);
    const auto candidate = std::filesystem::u8path(prefix + "XXXXXX");
    const auto parent = candidate.parent_path();
    const auto parentUtf8 = parent.generic_u8string();
    const auto r = resolve(parent.empty() ? "." : std::string(parentUtf8.begin(), parentUtf8.end()), Access::Write, "mkdtemp");
    // Only the parent is resolved. A literal prefixXXXXXX entry is not the
    // directory libc will create and must not redirect or deny this operation.
    const auto patternUtf8 = (std::filesystem::u8path(r.resolved.real) / candidate.filename()).generic_u8string();
    std::string pattern(patternUtf8.begin(), patternUtf8.end());
    if (!fsapi::mkdtemp(pattern.data())) throwErrno(errno, "mkdtemp", prefix);
    return pattern;
  }

  // Removes `real`, and everything below it when it is a directory, in
  // memory bounded by kRemoveWorkspaceBytes. Every operation inside the
  // tree is relative to a directory descriptor it holds: fstatat with
  // AT_SYMLINK_NOFOLLOW, unlinkat, and openat with O_NOFOLLOW | O_DIRECTORY
  // to descend, so an ancestor replaced by a symlink while it works is
  // never followed out of the tree. It never resolves a path of several
  // components inside the tree. It reads a batch from the current directory
  // (DirBatch), unlinks entries until it meets a directory, descends into
  // it, and reads the directory again from its start after each batch; an
  // empty directory is closed and removed from its parent. A tree deeper
  // than kMaxRemoveDepth fails with ENAMETOOLONG. Only `real` itself, the
  // confined target, is reached by path, as every confined operation is
  // (host/paths.h). Checks `stop` before each batch and each entry and
  // returns false when it stopped, with part of the tree removed.
  //
  // With `guard`, an entry named `.nodetool` stops the removal with EACCES,
  // for a tree that gained one after refuseHeldReserved looked.
  bool removeTree(const std::string& real, const std::string& path, bool guard,
                  const std::stop_token& stop = {}) const {
    const std::string leaf = real.substr(real.rfind('/') + 1);
    UniqueFd parent(fsapi::open(parentOf(real).c_str(), O_RDONLY | O_DIRECTORY | O_CLOEXEC));
    if (!parent) throwErrno(errno, "rm", path);
    fsapi::FileStat st {};
    if (fsapi::fstatat(parent.get(), leaf.c_str(), &st, AT_SYMLINK_NOFOLLOW) != 0) throwErrno(errno, "rm", path);
    if (!S_ISDIR(st.st_mode)) {
      if (fsapi::unlinkat(parent.get(), leaf.c_str(), 0) != 0) throwErrno(errno, "rm", path);
      return true;
    }
    std::vector<RemoveLevel> levels;
    levels.reserve(kMaxRemoveDepth);
    auto batch = std::make_unique<DirBatch>();
    auto descend = [&](int at, const char* name) {
      if (levels.size() >= kMaxRemoveDepth) {
        throw FsError("ENAMETOOLONG", "rm", path,
                      "the tree is more than " + std::to_string(kMaxRemoveDepth) + " directories deep");
      }
      const int fd = fsapi::openat(at, name, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
      if (fd < 0) throwErrno(errno, "rm", path);
      RemoveLevel& level = levels.emplace_back();
      level.fd = UniqueFd(fd);
      std::strncpy(level.name.data(), name, NAME_MAX);
    };
    descend(parent.get(), leaf.c_str());
    while (!levels.empty()) {
      if (stop.stop_requested()) return false;
      const int dir = levels.back().fd.get();
      const size_t count = batch->read(dir, path, [&] {
        hook("rm:batch", levels.capacity() * sizeof(RemoveLevel) + sizeof(DirBatch) + DirBatch::kStreamBytes);
      });
      if (count == 0) {
        const RemoveLevel done = std::move(levels.back());
        levels.pop_back();
        const int at = levels.empty() ? parent.get() : levels.back().fd.get();
        if (fsapi::unlinkat(at, done.name.data(), AT_REMOVEDIR) != 0) throwErrno(errno, "rm", path);
        continue;
      }
      for (size_t i = 0; i < count; ++i) {
        if (stop.stop_requested()) return false;
        const char* name = batch->name(i);
        if (guard && reservedName(name)) throw FsError("EACCES", "rm", path, kHoldsReserved);
        bool directory = batch->type(i) == DT_DIR;
        if (batch->type(i) == DT_UNKNOWN) {
          if (fsapi::fstatat(dir, name, &st, AT_SYMLINK_NOFOLLOW) != 0) {
            if (errno == ENOENT) continue;
            throwErrno(errno, "rm", path);
          }
          directory = S_ISDIR(st.st_mode);
        }
        if (directory) {
          // The rest of this batch is read again after the subtree.
          descend(dir, name);
          break;
        }
        if (fsapi::unlinkat(dir, name, 0) != 0 && errno != ENOENT) throwErrno(errno, "rm", path);
      }
    }
    return true;
  }

  // Whether `real` lies in a root that reserves `.nodetool/`.
  bool guarded(const std::string& real) const {
    const RootCache::Roots current = roots();
    return std::any_of(current->begin(), current->end(),
                       [&](const Root& root) { return root.reservesNodetool && isWithin(root.dir, real); });
  }

  // Throws EACCES when the directory `real` in a guarded root holds a
  // `.nodetool` directory at any depth: NodeTool's own files, or the folder
  // of another project, which a Personal workspace can hold. Moving or
  // removing the tree would take it along, so the whole operation is refused
  // before anything changes, as StorageWorkspace.move refuses it.
  void refuseHeldReserved(const std::string& real, const std::string& path, const char* syscall) const {
    if (!guarded(real)) return;
    UniqueFd parent(fsapi::open(parentOf(real).c_str(), O_RDONLY | O_DIRECTORY | O_CLOEXEC));
    if (!parent) throwErrno(errno, syscall, path);
    const std::string leaf = real.substr(real.rfind('/') + 1);
    UniqueFd fd(fsapi::openat(parent.get(), leaf.c_str(), O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC));
    if (!fd) throwErrno(errno, syscall, path);
    if (std::make_unique<ReservedScan>()->holdsReserved(std::move(fd), path, syscall)) {
      throw FsError("EACCES", syscall, path, kHoldsReserved);
    }
  }

  // The directory holding `entry`, opened component-by-component from
  // `entry.root->dir` with O_DIRECTORY | O_NOFOLLOW for the *at() call that
  // acts on the entry's leaf. Errors name `path`.
  static UniqueFd openParent(const ResolvedEntry& entry, const std::string& path, const char* syscall) {
    if (entry.root == nullptr) throw FsError("EACCES", syscall, path);
    return openDirectoryBelowRoot(entry.root->dir, entry.parent, path, syscall);
  }

  // The removal, unlink, rmdir and rename below act on the entry a path
  // names (confineEntry): a symlink there is removed or moved itself, and
  // what it points at is left alone.

  // Returns false when `stop` ended a recursive removal part-way.
  bool rm(const std::string& path, bool recursive, bool force, const std::stop_token& stop = {}) const {
    ResolvedEntryWithRoots entry;
    try {
      entry = resolveEntry(path, "rm");
    } catch (const FsError& e) {
      if (force && e.code == "ENOENT") return true;
      throw;
    }
    const std::string real = entry.entry.path();
    fsapi::FileStat st {};
    if (fsapi::lstat(real.c_str(), &st) != 0) {
      if (force && errno == ENOENT) return true;
      throwErrno(errno, "rm", path);
    }
    if (S_ISDIR(st.st_mode) && !recursive) {
      throw FsError("EISDIR", "rm", path);  // Node: ERR_FS_EISDIR
    }
    if (S_ISDIR(st.st_mode)) refuseHeldReserved(real, path, "rm");
    return removeTree(real, path, guarded(real), stop);
  }

  // A symlink to a directory is not a directory: ENOTDIR, as rmdir(2).
  void rmdir(const std::string& path) const {
    const ResolvedEntryWithRoots entry = resolveEntry(path, "rmdir");
    UniqueFd parent = openParent(entry.entry, path, "rmdir");
    if (fsapi::unlinkat(parent.get(), entry.entry.leaf.c_str(), AT_REMOVEDIR) != 0) throwErrno(errno, "rmdir", path);
  }

  void unlink(const std::string& path) const {
    const ResolvedEntryWithRoots entry = resolveEntry(path, "unlink");
    UniqueFd parent = openParent(entry.entry, path, "unlink");
    if (fsapi::unlinkat(parent.get(), entry.entry.leaf.c_str(), 0) != 0) throwErrno(errno, "unlink", path);
  }

  // Neither side may be a granted root (confineEntry). A symlink at `to` is
  // replaced, not followed.
  void rename(const std::string& from, const std::string& to) const {
    const RootCache::Roots current = roots();
    const ResolvedEntry a = confineEntry(*current, cwd, from, "rename");
    const ResolvedEntry b = confineEntry(*current, cwd, to, "rename");
    UniqueFd fromParent = openParent(a, from, "rename");
    fsapi::FileStat st {};
    if (fsapi::fstatat(fromParent.get(), a.leaf.c_str(), &st, AT_SYMLINK_NOFOLLOW) != 0) {
      throwErrno(errno, "rename", from);
    }
    if (S_ISDIR(st.st_mode)) refuseHeldReserved(a.path(), from, "rename");
    UniqueFd toParent = openParent(b, to, "rename");
    if (fsapi::renameat(fromParent.get(), a.leaf.c_str(), toParent.get(), b.leaf.c_str()) != 0) {
      throwErrno(errno, "rename", from);
    }
  }

  void copyFile(const std::string& from, const std::string& to) const {
    writeFile(to, readFile(from), false);
  }

  // copyFile without holding the file: the source is checked as readFile
  // checks it, then streamed through one kCopyChunk buffer into a unique
  // sibling temporary file in the destination's held parent directory and
  // atomically swapped via renameat(). A source and destination that are one
  // file are left as they are, as the synchronous copy leaves them. On error
  // or stop, the temporary file is unlinked and the destination stays intact.
  // Returns false when `stop` ended the copy part-way.
  bool copyFileStreaming(const std::string& from, const std::string& to, const std::stop_token& stop) const {
    OpenedFile source = openRead(from);
    fsapi::FileStat in {};
    if (fsapi::fstat(source.fd.get(), &in) != 0) throwErrno(errno, "fstat", from);
    const ResolvedWithRoots r = resolve(to, Access::Write, "open");
    hook("copy:resolved", 0);
    WriteParent parent = openWriteParent(r.resolved, to, "open");
    fsapi::FileStat out {};
    const bool targetExists = checkOverwriteTarget(parent.dir.get(), parent.leaf, to, "open", &out,
                                                   /*verifyWriteAccess=*/true, &in);
    if (targetExists && sameFileIdentity(in, out)) return true;
    if (stop.stop_requested()) return false;
    StagedFile staged(std::move(parent.dir), std::move(parent.leaf), to, tempInstance, tempSeq,
                      targetExists, out, &hooks);
    std::vector<uint8_t> chunk(kCopyChunk);
    uint64_t copied = 0;
    for (;;) {
      if (stop.stop_requested()) return false;
      fsapi::Count n = fsapi::read(source.fd.get(), chunk.data(), chunk.size());
      if (n < 0) {
        if (errno == EINTR) continue;
        throwErrno(errno, "read", from);
      }
      if (n == 0) break;
      copied += uint64_t(n);
      if (copied > kMaxReadBytes) throw FsError("EFBIG", "read", from);
      writeAll(staged.fd(), chunk.data(), size_t(n), to);
      hook("copy:chunk", copied);
    }
    if (stop.stop_requested()) return false;
    staged.commit();
    return true;
  }
};

// The identity of one installFiles() call, which a handle names as its
// owner, so a handle from another install is refused. Holds nothing.
//
// Thread affinity: none, immutable. Ownership: shared by the install and its
// tokens, so an owner's address is never reused while a token names it.
struct HandleOwner {};

// A file handle's resource: the descriptor, owned by its ResourceControl.
//
// Thread affinity: the control's active operation, one at a time, then the
// lane reaper that destroys it, which closes the descriptor if no close
// operation did.
struct HandleBody final : ResourceBody {
  explicit HandleBody(UniqueFd f) : fd(std::move(f)) {}
  UniqueFd fd;
};

// What the guest holds for an open handle: an opaque native object.
//
// Thread affinity: worker only, like the engine that finalizes it.
// Ownership: shared by the JavaScript object (Engine::nativeObject) and the
// host functions that look it up during a call.
struct FileHandleToken final : js::NativePayload {
  // Shared with its queued operations and the lane, see ResourceControl.
  std::shared_ptr<ResourceControl> control;
  // Compared by identity only.
  std::shared_ptr<const HandleOwner> owner;
  std::string path;
  // Set when the guest called close. Later calls fail with EBADF at once.
  bool closing = false;
};

// One read of a handle: `length` bytes at `position`, or at the cursor.
//
// Thread affinity: the I/O lane thread that runs it, as the control's
// active operation.
class HandleRead final : public ResourceOperation {
public:
  HandleRead(std::shared_ptr<ResourceControl> control, size_t length, std::optional<fsapi::Offset> position,
             std::string path)
      : ResourceOperation(std::move(control)), length_(length), position_(position), path_(std::move(path)) {}

  JobCost cost() const override { return {path_.size(), length_, 0}; }

protected:
  JobOutcome apply(ResourceBody& body, nodetool::jobs::ResourceOperationContext& context) override {
    if (context.stop().stop_requested()) return JobOutcome::stopped();
    auto& handle = static_cast<HandleBody&>(body);
    if (!handle.fd) throw FsError("EBADF", "read", path_, "closed or foreign file handle");
    std::vector<uint8_t> bytes(length_);
    fsapi::Count count;
    do {
      count = position_ ? fsapi::pread(handle.fd.get(), bytes.data(), length_, *position_)
                        : fsapi::read(handle.fd.get(), bytes.data(), length_);
    } while (count < 0 && errno == EINTR);
    if (count < 0) throwErrno(errno, "read", path_);
    bytes.resize(static_cast<size_t>(count));
    return JobOutcome::value(std::make_unique<FileBytes>(std::move(bytes)));
  }

private:
  size_t length_;
  std::optional<fsapi::Offset> position_;
  std::string path_;
};

// Explicit close: the terminal operation, after every read accepted before
// it. Closes the descriptor whether or not a stop was requested.
//
// Thread affinity: as HandleRead.
class HandleClose final : public ResourceOperation {
public:
  explicit HandleClose(std::shared_ptr<ResourceControl> control) : ResourceOperation(std::move(control)) {}

protected:
  JobOutcome apply(ResourceBody& body, nodetool::jobs::ResourceOperationContext&) override {
    static_cast<HandleBody&>(body).fd.reset();
    return JobOutcome::value(nullptr);
  }
};

// A handle opened outside a run, for the synchronous handle functions. It
// owns its descriptor and is used only on the worker.
//
// Thread affinity: worker only. Ownership: shared by the JavaScript object
// (Engine::nativeObject) and a host function call that looks it up; the
// install's table holds it weakly.
struct SyncHandle final : js::NativePayload {
  std::shared_ptr<const HandleOwner> owner;
  UniqueFd fd;
  std::string path;
};

// The host functions' state for one install.
//
// Thread affinity: worker only. Jobs never reach it: they hold `grants`.
struct Files {
  // Shared with every job of the asynchronous functions, which may run
  // after this install is gone. Immutable.
  std::shared_ptr<const FileGrants> grants;
  // Compared by identity only.
  const std::shared_ptr<const HandleOwner> owner = std::make_shared<const HandleOwner>();
  // The handles this install opened. Weak: the guest's token and the
  // handle's own operations keep a handle alive.
  struct Entry {
    std::weak_ptr<ResourceControl> control;
    std::weak_ptr<FileHandleToken> token;
  };
  std::vector<Entry> handles;
  // The handles opened outside a run. Weak, as `handles`.
  std::vector<std::weak_ptr<SyncHandle>> syncHandles;

  // Handles that count against the quota: open, and not closing.
  size_t liveHandles() {
    std::erase_if(handles, [](const Entry& entry) {
      const auto control = entry.control.lock();
      return !control || control->state() == ResourceControl::State::Retired;
    });
    std::erase_if(syncHandles, [](const auto& weak) {
      const auto handle = weak.lock();
      return !handle || !handle->fd;
    });
    size_t live = syncHandles.size();
    for (const auto& entry : handles) {
      const auto control = entry.control.lock();
      const auto token = entry.token.lock();
      if (control && token && !token->closing && control->state() == ResourceControl::State::Open) ++live;
    }
    return live;
  }

  // Run cleanup: aborts every handle. Its queued reads and close reject with
  // an AbortError, its running read is asked to stop, and the lane's reaper
  // closes its descriptor once nothing uses it.
  void abortHandles() {
    for (const auto& entry : handles) {
      if (auto control = entry.control.lock()) control->abort("The file handle was closed at the end of the run");
      if (auto token = entry.token.lock()) token->closing = true;
    }
    handles.clear();
    for (const auto& weak : syncHandles) {
      if (auto handle = weak.lock()) handle->fd.reset();
    }
    syncHandles.clear();
  }

  std::shared_ptr<SyncHandle> syncHandle(js::Engine& e, const js::Value& value, const char* syscall) const {
    auto handle = std::dynamic_pointer_cast<SyncHandle>(e.nativePayload(value));
    if (!handle || handle->owner != owner || !handle->fd) {
      throw FsError("EBADF", syscall, "", "closed or foreign file handle");
    }
    return handle;
  }

  std::shared_ptr<FileHandleToken> handle(js::Engine& e, const js::Value& value, const char* syscall) const {
    auto token = std::dynamic_pointer_cast<FileHandleToken>(e.nativePayload(value));
    if (!token || token->owner != owner || token->closing ||
        token->control->state() != ResourceControl::State::Open) {
      throw FsError("EBADF", syscall, "", "closed or foreign file handle");
    }
    return token;
  }
};

std::string stringArg(js::Engine& en, Args a, size_t i) {
  return a.size() > i && !en.isUndefined(a[i]) && !en.isNull(a[i]) ? en.toString(a[i]) : std::string();
}

bool flagArg(js::Engine& en, Args a, size_t i) { return a.size() > i && en.toBoolean(a[i]); }

// What an asynchronous host function needs before it copies its arguments:
// the bound run and its I/O lane, and a reservation on the run.
//
// Thread affinity: worker only, for the length of one host function call.
struct Submission {
  AsyncRun& run;
  JobExecutor& io;
  nodetool::jobs::Reservation reservation;
};

Submission begin(const RunBinding& binding) {
  AsyncRun* run = binding.run();
  JobExecutor* io = binding.io();
  if (!run || !io) throw std::runtime_error("asynchronous file operations need a running graph");
  return Submission{*run, *io, run->reserve()};
}

// A path argument, copied into `reservation`.
std::string pathArg(js::Engine& en, Args a, size_t i, nodetool::jobs::Reservation& reservation,
                    const char* name = "path") {
  if (a.size() <= i || !en.isString(a[i])) throw std::invalid_argument(std::string(name) + " must be a string");
  return snapshotString(en, a[i], name, reservation);
}

// Converts a TextResult to a JavaScript string, or undefined without one.
ResultConverter textConverter() {
  return [](ResultConversion& conversion) -> js::Value {
    auto* text = dynamic_cast<TextResult*>(conversion.payload());
    if (!text) return conversion.engine().undefined();
    conversion.chargeCopy(text->text.size());
    return conversion.engine().string(text->text);
  };
}

JobOutcome text(std::string value) { return JobOutcome::value(std::make_unique<TextResult>(std::move(value))); }

}  // namespace

void setFileJobHooks(js::Engine& engine, FileJobHooks hooks) {
  engine.setHostState(kHooksState, std::make_shared<HooksState>(std::move(hooks)));
}

void installFiles(js::Engine& e, const js::Value& object, const HostOptions& options) {
  // Shared by every host function below, each of which captures it. The
  // engine holds the functions, so no single one of them can own it.
  auto files = std::make_shared<Files>();
  {
    auto grants = std::make_shared<FileGrants>();
    if (auto state = std::dynamic_pointer_cast<HooksState>(e.hostState(kHooksState))) grants->hooks = state->hooks;
    RootCache::Dirs fixed;
    if (!options.workspaceDir.empty()) fixed.emplace_back(options.workspaceDir, true);
    if (!options.sqliteDirectory.empty()) fixed.emplace_back(options.sqliteDirectory, true);
    for (const auto& d : options.readRoots) fixed.emplace_back(d, false);
    for (const auto& d : options.writeRoots) fixed.emplace_back(d, true);
    grants->rootCache = std::make_unique<RootCache>(
        [fixed = std::move(fixed), workspaceDir = options.workspaceDir](const RootCache::Dirs& dynamic) {
          RootCache::Dirs dirs = fixed;
          dirs.insert(dirs.end(), dynamic.begin(), dynamic.end());
          std::vector<Root> roots = canonicalRoots(dirs);
          reserveWorkspace(roots, workspaceDir);
          return roots;
        },
        options.dynamicReadRoots, options.dynamicWriteRoots);
    if (!options.workspaceDir.empty()) {
      const auto workspaceRoots = canonicalRoots({{options.workspaceDir, true}});
      if (!workspaceRoots.empty()) grants->cwd = workspaceRoots.front().dir;
    }
    files->grants = std::move(grants);
  }
  // Shared with the engine's host state and every function that submits.
  const std::shared_ptr<RunBinding> binding = RunBinding::of(e);
  const std::shared_ptr<const FileGrants> grants = files->grants;

  e.addRunCleanup([files] { files->abortHandles(); });

  // --- synchronous -----------------------------------------------------------

  e.set(object, "cwd", e.function("cwd", 0, [grants](js::Engine& en, Args) {
    return en.string(grants->cwd);
  }));
  e.set(object, "readFile", e.function("readFile", 1, [grants](js::Engine& en, Args a) {
    auto data = grants->readFile(stringArg(en, a, 0));
    return en.bytes(data.data(), data.size());
  }));
  e.set(object, "writeFile", e.function("writeFile", 4, [grants](js::Engine& en, Args a) {
    if (a.size() < 2 || !en.isBytes(a[1])) throw std::runtime_error("files.writeFile needs bytes");
    grants->writeFile(stringArg(en, a, 0), en.toBytes(a[1]), flagArg(en, a, 2), {}, flagArg(en, a, 3));
    return en.undefined();
  }));
  e.set(object, "stat", e.function("stat", 2, [grants](js::Engine& en, Args a) {
    return en.string(grants->stat(stringArg(en, a, 0), flagArg(en, a, 1)).dump());
  }));
  e.set(object, "isNestedFolder", e.function("isNestedFolder", 1, [grants](js::Engine& en, Args a) {
    return en.boolean(grants->isNestedFolder(stringArg(en, a, 0)));
  }));
  e.set(object, "readdir", e.function("readdir", 1, [grants](js::Engine& en, Args a) {
    return en.string(grants->readdir(stringArg(en, a, 0)).dump());
  }));
  e.set(object, "mkdir", e.function("mkdir", 2, [grants](js::Engine& en, Args a) {
    auto first = grants->mkdir(stringArg(en, a, 0), flagArg(en, a, 1));
    return first ? en.string(*first) : en.undefined();
  }));
  e.set(object, "mkdtemp", e.function("mkdtemp", 1, [grants](js::Engine& en, Args args) {
    return en.string(grants->mkdtemp(stringArg(en, args, 0)));
  }));
  e.set(object, "rm", e.function("rm", 3, [grants](js::Engine& en, Args a) {
    grants->rm(stringArg(en, a, 0), flagArg(en, a, 1), flagArg(en, a, 2));
    return en.undefined();
  }));
  e.set(object, "rmdir", e.function("rmdir", 1, [grants](js::Engine& en, Args a) {
    grants->rmdir(stringArg(en, a, 0));
    return en.undefined();
  }));
  e.set(object, "unlink", e.function("unlink", 1, [grants](js::Engine& en, Args a) {
    grants->unlink(stringArg(en, a, 0));
    return en.undefined();
  }));
  e.set(object, "rename", e.function("rename", 2, [grants](js::Engine& en, Args a) {
    grants->rename(stringArg(en, a, 0), stringArg(en, a, 1));
    return en.undefined();
  }));
  e.set(object, "copyFile", e.function("copyFile", 2, [grants](js::Engine& en, Args a) {
    grants->copyFile(stringArg(en, a, 0), stringArg(en, a, 1));
    return en.undefined();
  }));
  e.set(object, "realpath", e.function("realpath", 1, [grants](js::Engine& en, Args a) {
    return en.string(grants->resolve(stringArg(en, a, 0), Access::Read, "realpath").resolved.real);
  }));

  // --- asynchronous ----------------------------------------------------------
  //
  // Each copies its arguments into a reservation on the run, then submits a
  // job that owns the copies and a reference to the immutable grants.
  // Cancellable: the run's cancellation rejects them with an AbortError. A
  // job already running may still complete its effect.

  e.set(object, "bound", e.function("bound", 0, [binding](js::Engine& en, Args) {
    return en.boolean(binding->run() != nullptr);
  }));

  // A whole-file read: the open step here, the read step from the converter
  // (host/file_jobs.h).
  e.set(object, "readFileAsync", e.function("readFileAsync", 1, [grants, binding](js::Engine& en, Args a) {
    Submission s = begin(*binding);
    std::string path = pathArg(en, a, 0, s.reservation);
    const JobCost cost{path.size(), 0, 0};
    auto job = makeCostedJob(cost, [grants, path = std::move(path)](std::stop_token) {
      return JobOutcome::value(std::make_unique<OpenedFile>(grants->openRead(path)));
    });
    return s.run.submit(s.io, std::move(job), wholeFileConverter(binding), true, std::move(s.reservation));
  }));
  e.set(object, "writeFileAsync", e.function("writeFileAsync", 4, [grants, binding](js::Engine& en, Args a) {
    Submission s = begin(*binding);
    std::string path = pathArg(en, a, 0, s.reservation);
    if (a.size() < 2) throw std::runtime_error("files.writeFileAsync needs bytes");
    std::vector<uint8_t> data = snapshotBytes(en, a[1], "data", s.reservation);
    const bool append = flagArg(en, a, 2);
    const bool exclusive = flagArg(en, a, 3);
    const JobCost cost{path.size() + data.size(), 0, 0};
    auto job = makeCostedJob(cost, [grants, path = std::move(path), data = std::move(data), append, exclusive](
                                       std::stop_token stop) {
      return grants->writeFile(path, data, append, stop, exclusive) ? JobOutcome::value(nullptr)
                                                                    : JobOutcome::stopped();
    });
    return s.run.submit(s.io, std::move(job), nullptr, true, std::move(s.reservation));
  }));
  e.set(object, "statAsync", e.function("statAsync", 2, [grants, binding](js::Engine& en, Args a) {
    Submission s = begin(*binding);
    std::string path = pathArg(en, a, 0, s.reservation);
    const bool follow = flagArg(en, a, 1);
    const JobCost cost{path.size(), kMetadataBytes, 0};
    auto job = makeCostedJob(cost, [grants, path = std::move(path), follow](std::stop_token) {
      return text(grants->stat(path, follow).dump());
    });
    return s.run.submit(s.io, std::move(job), textConverter(), true, std::move(s.reservation));
  }));
  e.set(object, "readdirAsync", e.function("readdirAsync", 1, [grants, binding](js::Engine& en, Args a) {
    Submission s = begin(*binding);
    std::string path = pathArg(en, a, 0, s.reservation);
    const JobCost cost{path.size(), kMaxListingBytes, 0};
    auto job = makeCostedJob(cost, [grants, path = std::move(path)](std::stop_token) {
      return text(grants->readdir(path, kMaxListingBytes).dump());
    });
    return s.run.submit(s.io, std::move(job), textConverter(), true, std::move(s.reservation));
  }));
  e.set(object, "mkdirAsync", e.function("mkdirAsync", 2, [grants, binding](js::Engine& en, Args a) {
    Submission s = begin(*binding);
    std::string path = pathArg(en, a, 0, s.reservation);
    const bool recursive = flagArg(en, a, 1);
    const JobCost cost{path.size(), kMetadataBytes, 0};
    auto job = makeCostedJob(cost, [grants, path = std::move(path), recursive](std::stop_token) {
      auto first = grants->mkdir(path, recursive);
      return first ? text(std::move(*first)) : JobOutcome::value(nullptr);
    });
    return s.run.submit(s.io, std::move(job), textConverter(), true, std::move(s.reservation));
  }));
  e.set(object, "mkdtempAsync", e.function("mkdtempAsync", 1, [grants, binding](js::Engine& en, Args a) {
    Submission s = begin(*binding);
    std::string prefix = pathArg(en, a, 0, s.reservation, "prefix");
    const JobCost cost{prefix.size(), kMetadataBytes, 0};
    auto job = makeCostedJob(cost, [grants, prefix = std::move(prefix)](std::stop_token) {
      return text(grants->mkdtemp(prefix));
    });
    return s.run.submit(s.io, std::move(job), textConverter(), true, std::move(s.reservation));
  }));
  e.set(object, "rmAsync", e.function("rmAsync", 3, [grants, binding](js::Engine& en, Args a) {
    Submission s = begin(*binding);
    std::string path = pathArg(en, a, 0, s.reservation);
    const bool recursive = flagArg(en, a, 1), force = flagArg(en, a, 2);
    const JobCost cost{path.size(), 0, kRemoveWorkspaceBytes};
    auto job = makeCostedJob(cost, [grants, path = std::move(path), recursive, force](std::stop_token stop) {
      return grants->rm(path, recursive, force, stop) ? JobOutcome::value(nullptr) : JobOutcome::stopped();
    });
    return s.run.submit(s.io, std::move(job), nullptr, true, std::move(s.reservation));
  }));
  e.set(object, "rmdirAsync", e.function("rmdirAsync", 1, [grants, binding](js::Engine& en, Args a) {
    Submission s = begin(*binding);
    std::string path = pathArg(en, a, 0, s.reservation);
    const JobCost cost{path.size(), 0, 0};
    auto job = makeCostedJob(cost, [grants, path = std::move(path)](std::stop_token) {
      grants->rmdir(path);
      return JobOutcome::value(nullptr);
    });
    return s.run.submit(s.io, std::move(job), nullptr, true, std::move(s.reservation));
  }));
  e.set(object, "unlinkAsync", e.function("unlinkAsync", 1, [grants, binding](js::Engine& en, Args a) {
    Submission s = begin(*binding);
    std::string path = pathArg(en, a, 0, s.reservation);
    const JobCost cost{path.size(), 0, 0};
    auto job = makeCostedJob(cost, [grants, path = std::move(path)](std::stop_token) {
      grants->unlink(path);
      return JobOutcome::value(nullptr);
    });
    return s.run.submit(s.io, std::move(job), nullptr, true, std::move(s.reservation));
  }));
  e.set(object, "renameAsync", e.function("renameAsync", 2, [grants, binding](js::Engine& en, Args a) {
    Submission s = begin(*binding);
    std::string from = pathArg(en, a, 0, s.reservation, "from");
    std::string to = pathArg(en, a, 1, s.reservation, "to");
    const JobCost cost{from.size() + to.size(), 0, kScanWorkspaceBytes};
    auto job = makeCostedJob(cost, [grants, from = std::move(from), to = std::move(to)](std::stop_token) {
      grants->rename(from, to);
      return JobOutcome::value(nullptr);
    });
    return s.run.submit(s.io, std::move(job), nullptr, true, std::move(s.reservation));
  }));
  e.set(object, "copyFileAsync", e.function("copyFileAsync", 2, [grants, binding](js::Engine& en, Args a) {
    Submission s = begin(*binding);
    std::string from = pathArg(en, a, 0, s.reservation, "from");
    std::string to = pathArg(en, a, 1, s.reservation, "to");
    const JobCost cost{from.size() + to.size(), 0, kCopyChunk};
    auto job = makeCostedJob(cost, [grants, from = std::move(from), to = std::move(to)](std::stop_token stop) {
      return grants->copyFileStreaming(from, to, stop) ? JobOutcome::value(nullptr) : JobOutcome::stopped();
    });
    return s.run.submit(s.io, std::move(job), nullptr, true, std::move(s.reservation));
  }));
  e.set(object, "realpathAsync", e.function("realpathAsync", 1, [grants, binding](js::Engine& en, Args a) {
    Submission s = begin(*binding);
    std::string path = pathArg(en, a, 0, s.reservation);
    const JobCost cost{path.size(), kMetadataBytes, 0};
    auto job = makeCostedJob(cost, [grants, path = std::move(path)](std::stop_token) {
      return text(grants->resolve(path, Access::Read, "realpath").resolved.real);
    });
    return s.run.submit(s.io, std::move(job), textConverter(), true, std::move(s.reservation));
  }));

  // --- file handles ----------------------------------------------------------
  //
  // Outside a run, the synchronous forms open, read and close a handle on
  // the worker. Run cleanup closes those too.

  e.set(object, "openRead", e.function("openRead", 2, [files, grants](js::Engine& en, Args a) {
    if (a.size() < 2 || !en.isString(a[1]) || en.toString(a[1]) != "r") {
      throw std::runtime_error("files.openRead supports only read-only flags 'r'");
    }
    if (!en.isString(a[0])) throw std::runtime_error("files.openRead needs a path string");
    const std::string path = en.toString(a[0]);
    if (files->liveHandles() >= kMaxReadHandles) throw FsError("EMFILE", "open", path, "file handle quota exceeded");
    auto handle = std::make_shared<SyncHandle>();
    handle->fd = std::move(openRegularFile(grants->resolve(path, Access::Read, "open").resolved.real, path).fd);
    handle->owner = files->owner;
    handle->path = path;
    files->syncHandles.push_back(handle);
    return en.nativeObject(handle);
  }));
  e.set(object, "readHandle", e.function("readHandle", 3, [files](js::Engine& en, Args a) {
    if (a.size() < 3) throw std::runtime_error("files.readHandle needs handle, length and position");
    auto handle = files->syncHandle(en, a[0], "read");
    const size_t length = safeInteger(en, a[1], "length");
    if (length > kMaxHandleReadBytes) throw std::runtime_error("file read length exceeds 16 MiB limit");
    const bool current = en.isNull(a[2]);
    const size_t position = current ? 0 : safeInteger(en, a[2], "position");
    if (static_cast<long double>(position) > std::numeric_limits<fsapi::Offset>::max()) {
      throw std::runtime_error("file read position exceeds native offset range");
    }
    std::vector<uint8_t> bytes(length);
    fsapi::Count count;
    do {
      count = current ? fsapi::read(handle->fd.get(), bytes.data(), length)
                      : fsapi::pread(handle->fd.get(), bytes.data(), length, static_cast<fsapi::Offset>(position));
    } while (count < 0 && errno == EINTR);
    if (count < 0) throwErrno(errno, "read", handle->path);
    return en.bytes(bytes.data(), static_cast<size_t>(count));
  }));
  e.set(object, "closeHandle", e.function("closeHandle", 1, [files](js::Engine& en, Args a) {
    if (a.empty()) throw std::runtime_error("files.closeHandle needs a file handle");
    files->syncHandle(en, a[0], "close")->fd.reset();
    return en.undefined();
  }));

  // Opens on the I/O lane. The converter makes the handle's control on the
  // worker, where the quota is counted, so the quota holds for opens that
  // were in flight together.
  e.set(object, "openReadAsync", e.function("openReadAsync", 2, [files, grants, binding](js::Engine& en, Args a) {
    if (a.size() < 2 || !en.isString(a[1]) || en.toString(a[1]) != "r") {
      throw std::runtime_error("files.openRead supports only read-only flags 'r'");
    }
    if (a.empty() || !en.isString(a[0])) throw std::runtime_error("files.openRead needs a path string");
    Submission s = begin(*binding);
    std::string path = pathArg(en, a, 0, s.reservation);
    if (files->liveHandles() >= kMaxReadHandles) throw FsError("EMFILE", "open", path, "file handle quota exceeded");
    const JobCost cost{path.size(), 0, 0};
    auto job = makeCostedJob(cost, [grants, path = std::move(path)](std::stop_token) {
      OpenedFile opened = openRegularFile(grants->resolve(path, Access::Read, "open").resolved.real, path);
      return JobOutcome::value(std::make_unique<OpenedFile>(std::move(opened)));
    });
    auto convert = [files, binding](ResultConversion& conversion) -> js::Value {
      auto* opened = dynamic_cast<OpenedFile*>(conversion.payload());
      if (!opened) throw std::logic_error("an open delivered an unexpected payload");
      // The descriptor closes with the payload when this throws.
      if (files->liveHandles() >= kMaxReadHandles) {
        throw FsError("EMFILE", "open", opened->path, "file handle quota exceeded");
      }
      JobExecutor* io = binding->io();
      if (!io) throw std::runtime_error("the run of a file open has ended");
      auto token = std::make_shared<FileHandleToken>();
      token->control = ResourceControl::create("file handle '" + opened->path + "'",
                                               std::make_unique<HandleBody>(std::move(opened->fd)), *io);
      token->owner = files->owner;
      token->path = opened->path;
      files->handles.push_back(Files::Entry{token->control, token});
      return conversion.engine().nativeObject(token);
    };
    return s.run.submit(s.io, std::move(job), convert, true, std::move(s.reservation));
  }));
  e.set(object, "readHandleAsync", e.function("readHandleAsync", 3, [files, binding](js::Engine& en, Args a) {
    if (a.size() < 3) throw std::runtime_error("files.readHandle needs handle, length and position");
    auto token = files->handle(en, a[0], "read");
    const size_t length = safeInteger(en, a[1], "length");
    if (length > kMaxHandleReadBytes) throw std::runtime_error("file read length exceeds 16 MiB limit");
    std::optional<fsapi::Offset> position;
    if (!en.isNull(a[2])) {
      const size_t at = safeInteger(en, a[2], "position");
      if (static_cast<long double>(at) > std::numeric_limits<fsapi::Offset>::max()) {
        throw std::runtime_error("file read position exceeds native offset range");
      }
      position = static_cast<fsapi::Offset>(at);
    }
    Submission s = begin(*binding);
    s.reservation.reserveSnapshot(token->path.size());
    auto read = std::make_unique<HandleRead>(token->control, length, position, token->path);
    auto convert = [](ResultConversion& conversion) -> js::Value {
      auto* bytes = dynamic_cast<FileBytes*>(conversion.payload());
      if (!bytes) throw std::logic_error("a handle read delivered an unexpected payload");
      return conversion.adoptBytes(std::move(bytes->bytes));
    };
    return s.run.submit(token->control->operations(), std::move(read), convert, true, std::move(s.reservation));
  }));
  // Not cancellable: like cleanup, a close runs through the run's
  // cancellation, behind the reads accepted before it.
  e.set(object, "closeHandleAsync", e.function("closeHandleAsync", 1, [files, binding](js::Engine& en, Args a) {
    if (a.empty()) throw std::runtime_error("files.closeHandle needs a file handle");
    auto token = files->handle(en, a[0], "close");
    Submission s = begin(*binding);
    token->closing = true;
    return s.run.submit(token->control->terminal(), std::make_unique<HandleClose>(token->control), nullptr, false,
                        std::move(s.reservation));
  }));
}

}  // namespace gr::host
