#pragma once

#include <cstddef>
#include <cstdint>
#include <filesystem>
#include <functional>
#include <limits>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

// The file operations of the C++ store of the gap operations (gap_store.cpp,
// daemon.md 4.8). gap_files_posix.cpp and gap_files_win.cpp implement them.
// Free functions with no state: each is safe on any thread.
namespace nodetool::daemon::server::gapfiles {

// The identity and the size of one file. A link is not followed.
struct FileFacts {
    // The volume and the file id: st_dev and st_ino, or the volume serial
    // number and the file index on Windows.
    std::uint64_t device = 0;
    std::uint64_t inode = 0;
    std::uint64_t size = 0;
    // Milliseconds since the epoch, as fs.Stats.mtimeMs of Node.
    double mtimeMs = 0;
    bool regular = false;
};
std::optional<FileFacts> factsOf(const std::filesystem::path& path);

// Tri-state file facts check distinguishing confirmed absence (ENOENT/ENOTDIR)
// from permission, I/O, or symlink-loop errors (FS-15).
enum class FileFactsStatus : std::uint8_t { Ok, NotFound, Error };
struct FileFactsResult {
    FileFactsStatus status = FileFactsStatus::Error;
    FileFacts facts{};
};
FileFactsResult factsOfChecked(const std::filesystem::path& path);

// Every chunk of the file, in order. False: the file was not read to its end.
bool readChunks(const std::filesystem::path& path, const std::function<void(const char*, std::size_t)>& chunk);

enum class Created : std::uint8_t { Done, Exists, Failed };
// A new empty file. It never opens or replaces a file that exists.
Created createExclusive(const std::filesystem::path& path);
// One new directory. Its parent exists.
Created makeDirectory(const std::filesystem::path& path);
// One new private directory (0700 on POSIX). Its parent exists (W3P6-1).
Created makePrivateDirectory(const std::filesystem::path& path);
// Removes an empty directory (never recursive). Returns true if removed or already absent.
[[nodiscard]] bool removeEmptyDirectory(const std::filesystem::path& path) noexcept;

// Every byte of `from` into the file `to`, which exists, then a sync. The
// file `to` keeps its identity.
bool copyBytes(const std::filesystem::path& from, const std::filesystem::path& to);
// `staging` takes the bytes of `source`: a copy-on-write clone where the file
// system has one, otherwise a copy. `source` is never changed.
bool fillFrom(const std::filesystem::path& source, const std::filesystem::path& staging);
// Text into `path` through a temporary name, with a sync: a reader sees the
// old file or the new one.
bool writeFileAtomic(const std::filesystem::path& path, const std::string& text);
// Full durability sync (F_FULLFSYNC on macOS, fsync on Linux, FlushFileBuffers on Windows).
bool syncFile(const std::filesystem::path& path);
bool syncDirectory(const std::filesystem::path& dir);
// Qualifies that directory durability sync works on the filesystem hosting `dir`
// before mutating any project files (N14).
[[nodiscard]] bool probeDirectorySync(const std::filesystem::path& dir);
// Writes `data` to `path` via temp file + full sync + atomic rename + parent dir sync.
bool writeFileDurable(const std::filesystem::path& path, std::string_view data);
// Copies `from` to `to` via temp file + full sync + atomic rename + parent dir sync.
bool copyFileDurable(const std::filesystem::path& from, const std::filesystem::path& to);
enum class PlaceResult : std::uint8_t {
    Done,       // Namespace mutation succeeded AND parent directory sync(s) succeeded
    SyncFailed, // Namespace mutation SUCCEEDED on disk, but parent directory sync failed
    Exists,     // Destination already exists; neither source nor destination was modified
    Missing,    // Source does not exist; destination was not modified
    Failed,     // Failed before mutating the namespace (I/O, permission, or unsupported FS)
};
// Copies `from` to `to` via temp file + full sync + atomic rename + parent dir sync,
// distinguishing SyncFailed (replaced on disk, dir sync failed) from Failed (namespace untouched).
PlaceResult copyFileDurableChecked(const std::filesystem::path& from, const std::filesystem::path& to);
// Atomically moves `from` to `to` on the same filesystem WITHOUT overwriting an
// existing entry at `to` using OS atomic exclusive rename (renamex_np(RENAME_EXCL) on
// macOS, renameat2(RENAME_NOREPLACE) on Linux, MoveFileExW(..., 0) on Windows; never
// falls back to racy link+unlink). Distinguishes SyncFailed (moved on disk, dir sync
// failed) from Failed/Exists/Missing (namespace untouched).
PlaceResult moveFileNoOverwrite(const std::filesystem::path& from,
                                const std::filesystem::path& to);
// Atomically replaces `to` with `from` (same filesystem) and syncs affected parent
// directories, distinguishing SyncFailed (replaced on disk, dir sync failed) from Failed.
PlaceResult replaceFileDurable(const std::filesystem::path& from,
                               const std::filesystem::path& to);
// Copies `from` into a new uniquely-named temp file beside `nearTo`, full-syncs it,
// closes it, and outputs the temp path and its live FileFacts ((device, inode)) BEFORE
// any rename into place (W3P3-3). Returns false (cleaning up temp) on error.
bool stageFileCopyDurable(const std::filesystem::path& from,
                          const std::filesystem::path& nearTo,
                          std::filesystem::path& outTempPath,
                          FileFacts& outTempFacts);
enum class StageCopyStatus : std::uint8_t { Done, Exists, Failed };
struct StageCopyResult {
    StageCopyStatus status = StageCopyStatus::Failed;
    FileFacts facts{};
    std::string sha256; // SHA-256 of the exact bytes written into stagePath (W3P5-2)
};
// Copies `from` into the caller-specified deterministic batch-owned staging path
// `stagePath` using O_CREAT|O_EXCL|O_NOFOLLOW (POSIX) / CREATE_NEW (Windows).
// Invokes `onCreated(facts)` IMMEDIATELY upon exclusive creation (before copying bytes)
// so the caller can durably record `(device, inode)` ownership (W3P5-1).
// Returns Exists without modifying `stagePath` if a file already occupies `stagePath`.
StageCopyResult stageFileCopyToPathDurable(const std::filesystem::path& from,
                                           const std::filesystem::path& stagePath,
                                           const std::function<bool(const FileFacts&)>& onCreated = {});
// Copies `from` to a temp file beside `to`, full-syncs it, atomically places it at
// `to` WITHOUT overwriting an existing entry at `to`, and syncs `to.parent_path()`.
PlaceResult copyFileDurableNoOverwrite(const std::filesystem::path& from,
                                       const std::filesystem::path& to);
// Move-only RAII handle to an authorized root directory opened without following
// symlinks/reparse points and verified against FolderRoots pinned handle identity (N3).
// Eliminates root-swap and ancestor-redirection TOCTOU between root adoption and traversal.
struct DirIdentity {
    std::uint64_t device = 0;
    std::uint64_t inode = 0;
    bool valid = false;

    bool operator==(const DirIdentity& other) const noexcept = default;
};

struct AuthorizedRoot {
    std::filesystem::path path;
    DirIdentity pinnedIdentity;
};

// Captures the live directory identity ((st_dev, st_ino) on POSIX; (volumeSerial, fileIndex)
// on Windows) without following a symlink/reparse leaf.
DirIdentity dirIdentityOf(const std::filesystem::path& dir) noexcept;

class ConfinedRoot {
public:
    ConfinedRoot() = default;
    ConfinedRoot(const ConfinedRoot&) = delete;
    ConfinedRoot& operator=(const ConfinedRoot&) = delete;
    ConfinedRoot(ConfinedRoot&& other) noexcept;
    ConfinedRoot& operator=(ConfinedRoot&& other) noexcept;
    ~ConfinedRoot();

    [[nodiscard]] bool valid() const noexcept;
    [[nodiscard]] const std::filesystem::path& path() const noexcept { return m_path; }
    [[nodiscard]] std::intptr_t nativeHandle() const noexcept { return m_handle; }
    [[nodiscard]] const std::string& kernelPath() const noexcept { return m_kernelPath; }

    // Opens `directory` without following a symlink/reparse leaf, verifies the opened
    // handle's kernel identity directly against `authorizedRoots` (including any pinned
    // root DirIdentity captured at adoption and optional `expectedDirIdentity` captured
    // at staging registration), and retains the live handle for confined ops.
    static std::optional<ConfinedRoot> openAuthorized(const std::filesystem::path& directory,
                                                      const std::vector<AuthorizedRoot>& authorizedRoots,
                                                      DirIdentity expectedDirIdentity = {});

private:
    ConfinedRoot(std::intptr_t handle, std::filesystem::path canonicalPath, std::string kernelPath) noexcept;
    void reset() noexcept;

    std::intptr_t m_handle = -1;
    std::filesystem::path m_path;
    std::string m_kernelPath;
};

// Walks `relative` component-by-component beneath the ALREADY-OPENED `root` handle
// without following symlinks/reparse points or reopening `root` by pathname (N3),
// verifies the opened leaf is a regular file, copies its bytes durably into `dest`,
// and returns its SHA-256 hex digest.
std::optional<std::string> copyConfinedFileDurable(const ConfinedRoot& root,
                                                   const std::filesystem::path& relative,
                                                   const std::filesystem::path& dest);
// Normalizes and folds a UTF-8 path string according to the host OS case-insensitive
// filesystem rules (macOS NFD + Unicode case fold; Windows LCMapStringEx; ASCII fallback) (N15).
std::string foldPathCaseInsensitive(std::string_view utf8);
// Lowercase canonical path folding for stable Windows database journal namespace hashes (P3-NEW1).
std::string foldPathLowercase(std::string_view utf8);
// Detects Linux ext4/f2fs casefold directories (FS_CASEFOLD_FL) where userspace cannot
// replicate exact kernel Unicode casefold equivalence (N15). False on non-Linux platforms.
[[nodiscard]] bool isLinuxCasefoldDir(const std::filesystem::path& dir) noexcept;

// Tri-state SHA-256 file check distinguishing confirmed Absent (ENOENT) from I/O or
// permission failures (EACCES/EIO) so recovery never treats unreadable files as absent (N11).
enum class HashStatus : std::uint8_t { Ok, Absent, IoError };
struct FileHashResult {
    HashStatus status = HashStatus::IoError;
    std::string hash;
};
FileHashResult sha256FileChecked(const std::filesystem::path& path);
// SHA-256 hex digest of a regular file's bytes, or nullopt if absent/unreadable.
std::optional<std::string> sha256File(const std::filesystem::path& path);

enum class Renamed : std::uint8_t { Done, Exists, Refused, Failed };
// The exclusive rename of 4.8: it never replaces `to`. Refused: the file
// system has no such rename, so the caller takes the copy path.
Renamed renameExclusive(const std::filesystem::path& from, const std::filesystem::path& to);
// A rename that replaces `to`. Both names are in one directory.
bool replaceFile(const std::filesystem::path& from, const std::filesystem::path& to);
void removeFile(const std::filesystem::path& path) noexcept;
// Unlinks `path`. Returns true if unlinked or already absent; false on any failure.
[[nodiscard]] bool unlinkFile(const std::filesystem::path& path) noexcept;

// W3P6-2: verifies a captured regular file's SHA-256 matches `expectedHash` and disposes
// of it safely. On Windows, opens with FILE_SHARE_READ (no write sharing) and deletes via
// FileDispositionInfo on the verified handle; on POSIX, checks non-blocking flock(LOCK_EX)
// and re-verifies (st_dev, st_ino, size, mtime) before unlinking.
enum class DisposeResult : std::uint8_t { Clean, Divergent, Busy, Failed };
DisposeResult disposeRegularFileIfHashMatches(const std::filesystem::path& path,
                                              std::string_view expectedHash);

// T13P2-6: verifies that `folder` is an existing real directory with no symlink/reparse
// component along its path (allowing macOS OS root symlinks /var, /tmp, /etc).
[[nodiscard]] bool hasNoSymlinkAncestor(const std::filesystem::path& folder);

// T13P2-6: removes direct child directory `childName` inside `folder` without following
// symlinks/reparse points along `folder`, at `childName`, or inside `childName`.
// Returns true if absent or removed cleanly; false if symlink/reparse detected or failed.
[[nodiscard]] bool removeChildDirNoFollow(const std::filesystem::path& folder, std::string_view childName);

// Move-only RAII handle to a directory opened step-by-step without following
// symlinks/reparse points along any component (FS-11, FS-12, FS-14).
// Single owning thread.
class PinnedDir {
public:
    PinnedDir() = default;
    PinnedDir(const PinnedDir&) = delete;
    PinnedDir& operator=(const PinnedDir&) = delete;
    PinnedDir(PinnedDir&& other) noexcept;
    PinnedDir& operator=(PinnedDir&& other) noexcept;
    ~PinnedDir();

    [[nodiscard]] bool valid() const noexcept;
    [[nodiscard]] const std::filesystem::path& path() const noexcept { return m_path; }

    // Opens `dir` without following symlinks/reparse points at any component
    // (allowing macOS OS root symlinks /var, /tmp, /etc).
    static std::optional<PinnedDir> openNoFollow(const std::filesystem::path& dir);

    // Duplicates this pinned handle.
    [[nodiscard]] std::optional<PinnedDir> duplicate() const;

    // Opens a single direct child directory without following symlinks/reparse points.
    [[nodiscard]] std::optional<PinnedDir> openChildDir(std::string_view name) const;

    // Walks relative components via no-follow handles without creating missing directories.
    // An empty relative path returns a duplicate of this handle.
    [[nodiscard]] std::optional<PinnedDir> openRelativeDir(const std::filesystem::path& relative) const;

    // Walks relative components via no-follow handles, creating missing directories along
    // the way and refusing any symlink/reparse or non-directory component.
    [[nodiscard]] std::optional<PinnedDir> openOrCreateRelativeDir(const std::filesystem::path& relative) const;

    // Non-following stat of a direct child entry relative to this pinned handle.
    [[nodiscard]] FileFactsResult statEntry(std::string_view name) const;

    // Full durability sync of this directory handle.
    [[nodiscard]] bool sync() const noexcept;

    // Full durability sync of a direct regular child file (opened with O_NOFOLLOW).
    [[nodiscard]] bool syncEntry(std::string_view name) const noexcept;

    // Exclusively creates a new empty regular child file without following symlinks.
    [[nodiscard]] Created createExclusiveEntry(std::string_view name) const;

    // Lists direct entry names in this directory (excluding "." and "..").
    [[nodiscard]] std::optional<std::vector<std::string>> listEntryNames() const;

    // Reads a direct regular child file without following symlinks/reparse points.
    [[nodiscard]] std::optional<std::string> readRegularFile(
        std::string_view name, std::size_t maxBytes = std::numeric_limits<std::size_t>::max()) const;

    // Streams chunks of a direct regular child file opened without following symlinks.
    [[nodiscard]] bool readRegularFileChunks(std::string_view name,
                                             const std::function<void(const char*, std::size_t)>& chunk,
                                             FileFacts* outFacts = nullptr) const;

    // Copies `source` bytes into an existing direct regular child file and full-syncs it.
    [[nodiscard]] bool copyIntoExistingEntry(const std::filesystem::path& source, std::string_view destName) const;

    // Copies a direct regular child file of `*this` into `destDir/destName` via temp + sync + rename + dir sync.
    [[nodiscard]] bool copyRegularEntryToFile(std::string_view srcName, const PinnedDir& destDir,
                                              std::string_view destName) const;

    // Copies `source` into `*this/destName` exclusively (no overwrite) via temp + full sync + atomic
    // exclusive rename + dir sync. Never follows a symlink at `destName`.
    [[nodiscard]] PlaceResult copyFileExclusive(const std::filesystem::path& source, std::string_view destName,
                                                FileFacts* outFacts = nullptr) const;

    // Copies `source` into `*this/destName` (replacing a regular file if present, refusing symlinks/dirs)
    // via temp + full sync + atomic rename + dir sync, distinguishing SyncFailed from Failed.
    [[nodiscard]] PlaceResult copyFileReplace(const std::filesystem::path& source, std::string_view destName,
                                              FileFacts* outFacts = nullptr) const;

    // Moves `srcDir/srcName` over `*this/destName` (refusing symlink/dir leaf at `destName`) and syncs
    // affected directories, setting `*outCrossDevice = true` on EXDEV and distinguishing SyncFailed.
    [[nodiscard]] PlaceResult moveFromPinnedReplace(const PinnedDir& srcDir, std::string_view srcName,
                                                    std::string_view destName,
                                                    bool* outCrossDevice = nullptr) const;

    // Atomically renames `srcDir/srcName` to `*this/destName` without overwriting (no dir sync yet).
    [[nodiscard]] Renamed renameFromPinnedExclusive(const PinnedDir& srcDir, std::string_view srcName,
                                                    std::string_view destName, bool refuseForTest = false) const;

    // Renames a real subdirectory `srcParent/srcName` to `*this/destName` and syncs both parents.
    [[nodiscard]] bool renameSubdirFromPinned(const PinnedDir& srcParent, std::string_view srcName,
                                              std::string_view destName) const;

    // Verifies a direct regular child matches (device, inode) and optional SHA-256 before unlinking
    // and syncing this directory. Preserves divergent files cleanly.
    [[nodiscard]] DisposeResult unlinkIfIdentityMatches(std::string_view name, std::uint64_t device,
                                                        std::uint64_t inode,
                                                        std::string_view expectedSha256 = {}) const noexcept;

    // Unlinks a direct non-directory child entry without following symlinks/reparse points.
    // Returns true if removed or already absent; false on failure or if entry is a directory.
    [[nodiscard]] bool unlinkEntry(std::string_view name) const noexcept;

    // Removes an empty direct child directory without following symlinks/reparse points.
    // Returns true if removed or already absent; false if non-empty, symlink/non-directory, or failed.
    [[nodiscard]] bool removeEmptyChildDir(std::string_view name) const noexcept;

    // Walks relative parent components via no-follow handles and unlinks the leaf entry
    // if it is not a directory (never following symlinks in parents or leaf).
    [[nodiscard]] bool unlinkRelativeNoFollow(const std::filesystem::path& relative) const;

    // Walks relative parent components via no-follow handles and durably writes `data`
    // to the leaf regular file via temp file + sync + atomic rename + parent dir sync.
    [[nodiscard]] bool writeRelativeDurable(const std::filesystem::path& relative, std::string_view data) const;

private:
    PinnedDir(std::intptr_t handle, std::filesystem::path path) noexcept;
    void reset() noexcept;

    std::intptr_t m_handle = -1;
    std::filesystem::path m_path;
};

// Whether the current user can make an entry in the directory.
bool writableDirectory(const std::filesystem::path& path);
// The home folder of the current user, as os.homedir() of Node. Empty: unknown.
std::filesystem::path userHome();
// The system's text for the last failed call on this thread.
std::string lastError();

} // namespace nodetool::daemon::server::gapfiles
