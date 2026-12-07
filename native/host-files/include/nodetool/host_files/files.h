#pragma once

// The Files group of a host (docs/plans/native-apps/host-interface-native.md,
// D33): the folder of a project and the files in it. Every implementation
// answers with the server's names and shapes (sidecar.md, rule R5):
// - files::server: the server's projects.* and workspace.* procedures, for a
//   Remote host.
// - files::local: the daemon's project and workspace rows for the folder, and
//   the local disk for the files: read-only, with the server's filters. It
//   starts no process (rule R3).
// - files::memory (files_fake.h): the fake for tests.

#include <nodetool/core/result.h>

#include <cstdint>
#include <functional>
#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

namespace nodetool {

namespace session {
class ServerSession;
}  // namespace session

// The folder of a project: the `folder` of a projects.list row. Immutable value.
struct ProjectFolder {
    std::string projectId;    // Personal's id for a loose document
    std::string projectName;
    std::string workspaceId;  // empty: the project has no folder
    std::string path;         // absolute on the host's disk, empty for a cloud folder
    bool accessible = true;   // is_accessible: the folder is there and writable
};

// The file of a document in its project folder: the `file` of a
// projects.documents entry. Immutable value.
struct DocumentFile {
    std::string state;  // "ok", "invalid" or "missing"
    std::string path;
    std::string error;
};

// The document that a file of a project folder holds (projects.documentByFile).
// Immutable value.
struct DocumentRef {
    std::string type;  // "timeline", ...
    std::string ref;
    std::string name;
};

// One entry of workspace.listFiles. Immutable value.
struct FileEntry {
    std::string name;
    std::string path;  // relative to the folder root
    std::int64_t size = 0;
    bool isDir = false;
    std::string modifiedAt;  // ISO 8601
};

// The largest file readText answers (MAX_TEXT_FILE_BYTES of the server).
inline constexpr std::int64_t kMaxTextFileBytes = std::int64_t{2} * 1024 * 1024;

// Thread affinity: thread-safe. Every call returns at once and never blocks:
// call it from the UI thread and deliver the result with Op::then(receiver).
// Dropping the Op or its Task cancels the call. Errors: Unsupported when
// supports(method) is false, Offline when the server or the daemon does not
// answer, NotFound, NotGranted for a path the folder refuses, and the
// server's own errors otherwise.
class Files {
public:
    virtual ~Files() = default;
    // Whether this host serves `method`: "folder", "documentFile",
    // "documentByFile", "relocate", "restoreDocumentFile", "list",
    // "readText", "move" or "upload".
    virtual bool supports(std::string_view method) const = 0;
    // The folder of `projectId`, Personal's for "" and "default". An archived
    // project counts. Nullopt: no such project.
    virtual Op<std::optional<ProjectFolder>> folder(std::string projectId) = 0;
    // The file of the document `type`/`ref` in the folder of `projectId`.
    // Nullopt: the document has no file.
    virtual Op<std::optional<DocumentFile>> documentFile(std::string projectId, std::string type, std::string ref) = 0;
    // The document that the file at `path` holds. Nullopt: none.
    virtual Op<std::optional<DocumentRef>> documentByFile(std::string projectId, std::string path) = 0;
    // Points `projectId` at the folder's new place, and answers its folder.
    virtual Op<ProjectFolder> relocate(std::string projectId, std::string path) = 0;
    // Writes the missing file of a document again, and answers its file.
    virtual Op<std::optional<DocumentFile>> restoreDocumentFile(std::string type, std::string ref) = 0;
    // The entries of the directory `path` ("." or "" is the root) of the
    // folder `workspaceId`, sorted by path. No reserved .nodetool directory,
    // and no folder of another project, at any depth.
    virtual Op<std::vector<FileEntry>> list(std::string workspaceId, std::string path) = 0;
    // A text file of the folder, at most kMaxTextFileBytes. Invalid when it is larger.
    virtual Op<std::string> readText(std::string workspaceId, std::string path) = 0;
    // Moves a file or a directory into `directory` ("." is the root).
    virtual Op<void> move(std::string projectId, std::string source, bool isDirectory, std::string directory) = 0;
    // Copies a local file into `directory` of the project's folder.
    virtual Op<void> upload(std::string projectId, std::string localFile, std::string contentType,
                            std::string directory) = 0;
};

namespace files {

// One tRPC call of a server: `input` and the result are JSON text, as
// ServerSession::callTrpc answers `result.data`.
using Call = std::function<Op<std::string>(std::string procedure, std::string input, bool mutation)>;
// One upload of a local file into a project folder: POST /api/assets.
using Upload = std::function<Op<void>(std::string projectId, std::string localFile, std::string contentType,
                                      std::string directory)>;
// One call of the daemon: the method, its params as JSON text, and the
// reply's payload. `rows.get` and `rows.list` of the trusted host.
using DaemonCall = std::function<Op<Bytes>(std::string method, std::string params)>;

// The Remote group. Without `upload`, supports("upload") is false.
// Shared by the panels that call it while the host stays open.
std::shared_ptr<Files> server(Call call, Upload upload = {});
// The Remote group over a shared ServerSession, with its streaming upload.
std::shared_ptr<Files> server(std::shared_ptr<session::ServerSession> session);
// The Local group of the daemon's owner `userId`. The daemon has no methods
// for the document files, a move or an upload yet, so documentFile,
// documentByFile, relocate, restoreDocumentFile, move and upload are
// Unsupported.
std::shared_ptr<Files> local(DaemonCall call, std::string userId);

// The id of the asset directory of `path` ("." is the root) in a project:
// projectDirectoryId of the web's workspaceTreeActions.ts.
std::string projectDirectoryId(std::string_view projectId, std::string_view path);

}  // namespace files

}  // namespace nodetool
