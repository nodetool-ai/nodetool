#pragma once

// One project folder on this computer, read with the rules of the server's
// local workspace (createLocalWorkspace of @nodetool-ai/runtime-core and the
// workspace.listFiles procedure). Internal to nodetool_host_files.

#include <nodetool/host_files/files.h>

#include <filesystem>
#include <set>
#include <string>
#include <vector>

namespace nodetool::files {

// A UTF-8 path as a filesystem path, and back.
std::filesystem::path pathOf(const std::string& utf8);
std::string utf8Of(const std::filesystem::path& path);

// Immutable after construction. Reads the disk on the calling thread, so call
// it on a worker thread.
class LocalFolder {
public:
    // `others` are the paths of the owner's other folders. Those inside `root`
    // are nested folders: they hold the files of another project.
    LocalFolder(std::filesystem::path root, const std::vector<std::string>& others);

    // The entries of the directory `path` ("." or "" is the root), sorted by
    // path: directories and regular files, with no symbolic link, no
    // .nodetool and no nested folder. A directory with a .nodetool directory
    // is a nested folder too.
    Result<std::vector<FileEntry>> list(const std::string& path) const;
    // The text of the file at `path`, at most kMaxTextFileBytes.
    Result<std::string> readText(const std::string& path) const;

private:
    // The normalized key of `path`, after the checks of every read: relative,
    // in the folder, not reserved, in no nested folder.
    Result<std::string> checkedKey(const std::string& path) const;
    // Whether the directory at `key` is the folder of another project.
    bool nested(const std::string& key) const;
    bool nestedIn(const std::filesystem::path& root, const std::string& key) const;
    // Whether the existing `target` resolves to a place in the root.
    bool contained(const std::filesystem::path& target) const;

    std::filesystem::path m_root;
    std::set<std::string> m_declared;  // nested folder keys, lower case
};

}  // namespace nodetool::files
