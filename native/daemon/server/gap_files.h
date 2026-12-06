#pragma once

#include <cstddef>
#include <cstdint>
#include <filesystem>
#include <functional>
#include <optional>
#include <string>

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

// Every chunk of the file, in order. False: the file was not read to its end.
bool readChunks(const std::filesystem::path& path, const std::function<void(const char*, std::size_t)>& chunk);

enum class Created : std::uint8_t { Done, Exists, Failed };
// A new empty file. It never opens or replaces a file that exists.
Created createExclusive(const std::filesystem::path& path);
// One new directory. Its parent exists.
Created makeDirectory(const std::filesystem::path& path);

// Every byte of `from` into the file `to`, which exists, then a sync. The
// file `to` keeps its identity.
bool copyBytes(const std::filesystem::path& from, const std::filesystem::path& to);
// `staging` takes the bytes of `source`: a copy-on-write clone where the file
// system has one, otherwise a copy. `source` is never changed.
bool fillFrom(const std::filesystem::path& source, const std::filesystem::path& staging);
// Text into `path` through a temporary name, with a sync: a reader sees the
// old file or the new one.
bool writeFileAtomic(const std::filesystem::path& path, const std::string& text);

enum class Renamed : std::uint8_t { Done, Exists, Refused, Failed };
// The exclusive rename of 4.8: it never replaces `to`. Refused: the file
// system has no such rename, so the caller takes the copy path.
Renamed renameExclusive(const std::filesystem::path& from, const std::filesystem::path& to);
// A rename that replaces `to`. Both names are in one directory.
bool replaceFile(const std::filesystem::path& from, const std::filesystem::path& to);
void removeFile(const std::filesystem::path& path) noexcept;

// Whether the current user can make an entry in the directory.
bool writableDirectory(const std::filesystem::path& path);
// The home folder of the current user, as os.homedir() of Node. Empty: unknown.
std::filesystem::path userHome();
// The system's text for the last failed call on this thread.
std::string lastError();

} // namespace nodetool::daemon::server::gapfiles
