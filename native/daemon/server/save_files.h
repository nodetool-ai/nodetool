#pragma once

#include "save_kinds.h"
#include "save_sql.h"

#include <chrono>
#include <filesystem>
#include <functional>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

// The project file of a saved document (daemon-native-store.md, phase 3 step
// 1): the file name rules, the file write and the folder lock. It replaces
// document-file-sync.ts of project-services and folder-lock-file.ts of
// asset-services for the daemon. Everything here runs on the save store's
// worker thread.
namespace nodetool::daemon::server::savefiles {

// The file a workflow left in the project it moved from.
struct LeftFile {
    std::string projectId;
    std::string path;
    std::string hash;
};

// The file name stem of a document name (documentFileStem). The name is not
// normalized to NFC: the daemon links no Unicode tables.
std::string fileStem(std::string_view name, std::string_view untitled);

// The lock of one project folder among the processes that share a database
// (folder-lock-file.ts): an exclusive SQLite transaction on the lock's own
// database, then the lock file. Worker thread only. The destructor removes
// the lock file and ends the transaction.
class FolderLock {
public:
    // Waits until `deadline`. held() is false when the lock was not taken.
    FolderLock(const std::filesystem::path& database, const std::string& userId, const std::string& projectId,
               std::chrono::steady_clock::time_point deadline);
    FolderLock(const FolderLock&) = delete;
    FolderLock& operator=(const FolderLock&) = delete;
    ~FolderLock();
    bool held() const noexcept { return m_held; }

private:
    savesql::Db m_os;  // holds the exclusive transaction
    std::filesystem::path m_file;
    std::string m_text;
    bool m_held = false;
};

struct FileContext {
    sqlite3* db = nullptr;
    std::filesystem::path database;
    std::string userId;
    // The folders the host authorized (D13). A project folder outside them gets no file.
    std::vector<std::filesystem::path> roots;
    // Keeps the content of a file edit that a save replaces as a version of the
    // document. `edited` is the row with the content of the file. Returns the
    // failure text. Empty: the edit is not kept. It runs on the calling thread.
    std::function<std::optional<std::string>(const savekinds::KindInfo&, const savesql::Row& edited)> keepEdit;
};

// The document text of the bytes of a project file: the bytes themselves, or
// the text a sketch zip decodes to (sketch_file.h). Bytes that do not decode
// give a text that starts with a NUL and holds the reason, which the parse of
// the file reports as its error.
std::string documentText(const savekinds::KindInfo& kind, const std::string& bytes);
// The bytes of the project file for its document text. Nullopt: `error` says why.
std::optional<std::string> fileBytes(const savekinds::KindInfo& kind, const std::string& text, std::string& error);

// Writes the file of the stored row `id` in its project folder, under the
// folder lock. Returns the failure text, or nullopt. A row with no folder, and
// a kind with no file, is no failure.
std::optional<std::string> writeProjectFile(const FileContext& context, const savekinds::KindInfo& kind, const std::string& id);
// Removes the file a moved document left. It stays when it is another
// document's, when the document is back in that project, and when it holds an
// edit that is not valid. A valid edit is kept as a version first. `replay`:
// the row no longer refers to the file, so only a file that names `id` goes.
std::optional<std::string> removeLeftFile(const FileContext& context, const savekinds::KindInfo& kind, const std::string& id,
                                          const LeftFile& left, bool replay);

} // namespace nodetool::daemon::server::savefiles
