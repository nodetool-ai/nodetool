#include "files_util.h"
#include "local_folder.h"

#include <nodetool/core/lane.h>
#include <nodetool/host_files/files.h>

#include <filesystem>

#if defined(_WIN32)
#include <io.h>
#else
#include <unistd.h>
#endif

namespace nodetool::files {

namespace {

using namespace detail;
namespace fs = std::filesystem;

bool loose(const std::string& projectId) { return projectId.empty() || projectId == "default"; }

// The rows of a rows.list payload: an array, or the array of an object (pageOf in daemon-store).
std::vector<Json> rowsOf(const Json& payload) {
    std::vector<Json> rows;
    const Json* list = payload.is_array() ? &payload : nullptr;
    if (!list && payload.is_object()) {
        for (const auto& [key, value] : payload.items()) {
            if (value.is_array()) { list = &value; break; }
        }
    }
    if (list) {
        for (const Json& row : *list) if (row.is_object()) rows.push_back(row);
    }
    return rows;
}

// Calls the daemon and hands the payload, as JSON, to `next` on the replying
// thread. An empty payload is null. `next` must not block.
template<class T, class F> void daemonThen(const DaemonCall& call, std::string method, const Json& params, Completion<T> out, F next) {
    link(call(std::move(method), params.dump()), out, [next = std::move(next)](Result<Bytes> reply, Completion<T> to) mutable {
        if (!reply) { to.complete(reply.error()); return; }
        if (reply.value().empty()) { next(Json(nullptr), to); return; }
        auto json = parsed(textOf(reply.value()), "daemon");
        if (!json) { to.complete(json.error()); return; }
        next(std::move(json).value(), to);
    });
}

// Runs `work()` on the lane and completes `out` with its result. The lane is
// gone when the group closed, which cancels the call.
template<class T, class F> void onLane(const std::weak_ptr<Lane>& lane, Completion<T> out, F work) {
    const auto owner = lane.lock();
    if (!owner) { out.complete(Error{Errc::Cancelled, "the files group is closed", {}}); return; }
    forwardInto(owner->submit<T>(Priority::Interactive, [work = std::move(work)](std::stop_token) mutable { return work(); }), out);
}

bool writable(const fs::path& path) {
#if defined(_WIN32)
    return _waccess(path.c_str(), 2) == 0;
#else
    return ::access(path.c_str(), W_OK) == 0;
#endif
}

// Thread-safe: m_call and m_userId are immutable, m_call is thread-safe,
// and disk work runs on m_lane.
class LocalFiles final : public Files {
public:
    LocalFiles(DaemonCall call, std::string userId) : m_call(std::move(call)), m_userId(std::move(userId)) {}
    LocalFiles(const LocalFiles&) = delete;
    LocalFiles& operator=(const LocalFiles&) = delete;
    ~LocalFiles() override { (void)m_lane->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2)); }

    bool supports(std::string_view method) const override {
        return method == "folder" || method == "documentByFile" || method == "list" || method == "readText";
    }

    Op<std::optional<ProjectFolder>> folder(std::string projectId) override {
        using Answer = std::optional<ProjectFolder>;
        Completion<Answer> out;
        auto result = out.operation();
        auto withProject = [call = m_call, lane = std::weak_ptr<Lane>(m_lane)](const Json& project, Completion<Answer> to) {
            if (!project.is_object()) { to.complete(Answer()); return; }
            ProjectFolder folder{stringOf(project, "id"), stringOf(project, "name"), stringOf(project, "workspace_id"), {}, true};
            if (folder.workspaceId.empty()) { to.complete(Answer(std::move(folder))); return; }
            daemonThen(call, "rows.get", Json{{"kind", "workspace"}, {"id", folder.workspaceId}}, to,
                       [lane, folder](const Json& workspace, Completion<Answer> last) mutable {
                           if (!workspace.is_object()) { folder.workspaceId.clear(); last.complete(Answer(std::move(folder))); return; }
                           folder.path = stringOf(workspace, "path");
                           onLane(lane, last, [folder]() mutable -> Result<Answer> {
                               std::error_code error;
                               const fs::path path = pathOf(folder.path);
                               folder.accessible = path.is_absolute() && fs::is_directory(path, error) && writable(path);
                               return Answer(std::move(folder));
                           });
                       });
        };
        if (!loose(projectId)) {
            daemonThen(m_call, "rows.get", Json{{"kind", "project"}, {"id", projectId}}, out, withProject);
            return result;
        }
        // The first project list makes the Personal project. Its row has kind "personal".
        daemonThen(m_call, "rows.list", Json{{"kind", "project"}, {"query", Json::object()}}, out,
                   [call = m_call, userId = m_userId, withProject](const Json& payload, Completion<Answer> to) {
                       for (const Json& row : rowsOf(payload)) {
                           if (stringOf(row, "kind") == "personal") { withProject(row, to); return; }
                       }
                       daemonThen(call, "rows.get", Json{{"kind", "project"}, {"id", "personal:" + userId}}, to, withProject);
                   });
        return result;
    }

    Op<std::optional<DocumentFile>> documentFile(std::string, std::string, std::string) override {
        return failed<std::optional<DocumentFile>>(unsupported("documentFile"));
    }
    Op<std::optional<DocumentRef>> documentByFile(std::string projectId, std::string path) override {
        using Answer = std::optional<DocumentRef>;
        Completion<Answer> out;
        auto result = out.operation();
        daemonThen(m_call, "projects.documentByFile", Json{{"id", std::move(projectId)}, {"path", std::move(path)}}, out,
                   [](const Json& doc, Completion<Answer> to) {
                       if (!doc.is_object()) { to.complete(Answer()); return; }
                       to.complete(Answer(DocumentRef{stringOf(doc, "type"), stringOf(doc, "ref"), stringOf(doc, "name")}));
                   });
        return result;
    }
    Op<ProjectFolder> relocate(std::string, std::string) override { return failed<ProjectFolder>(unsupported("relocate")); }
    Op<std::optional<DocumentFile>> restoreDocumentFile(std::string, std::string) override {
        return failed<std::optional<DocumentFile>>(unsupported("restoreDocumentFile"));
    }

    Op<std::vector<FileEntry>> list(std::string workspaceId, std::string path) override {
        return onFolder<std::vector<FileEntry>>(std::move(workspaceId), [path](const LocalFolder& folder) { return folder.list(path); });
    }

    Op<std::string> readText(std::string workspaceId, std::string path) override {
        return onFolder<std::string>(std::move(workspaceId), [path](const LocalFolder& folder) { return folder.readText(path); });
    }

    Op<void> move(std::string, std::string, bool, std::string) override { return failed<void>(unsupported("move")); }
    Op<void> upload(std::string, std::string, std::string, std::string) override { return failed<void>(unsupported("upload")); }

private:
    // Reads the owner's workspace rows, then runs `work` on the folder
    // `workspaceId` on the lane. The other rows inside it are its nested
    // folders, as the server's nestedFolders source names them.
    template<class T, class F> Op<T> onFolder(std::string workspaceId, F work) {
        Completion<T> out;
        auto result = out.operation();
        daemonThen(m_call, "rows.list", Json{{"kind", "workspace"}, {"query", Json::object()}}, out,
                   [lane = std::weak_ptr<Lane>(m_lane), workspaceId, work = std::move(work)](const Json& payload, Completion<T> to) mutable {
                       std::string root;
                       std::vector<std::string> others;
                       for (const Json& row : rowsOf(payload)) {
                           if (stringOf(row, "id") == workspaceId) root = stringOf(row, "path");
                           else others.push_back(stringOf(row, "path"));
                       }
                       if (root.empty()) { to.complete(Error{Errc::NotFound, "Workspace not found", workspaceId}); return; }
                       onLane(lane, to, [root, others, work = std::move(work)]() mutable -> Result<T> {
                           return work(LocalFolder(pathOf(root), others));
                       });
                   });
        return result;
    }

    const DaemonCall m_call;
    const std::string m_userId;
    // One worker for the disk. Shared with the daemon replies, which hold it
    // weakly: a reply that lands after the group closed is cancelled.
    const std::shared_ptr<Lane> m_lane = std::make_shared<Lane>(1);
};

}  // namespace

std::shared_ptr<Files> local(DaemonCall call, std::string userId) {
    return std::make_shared<LocalFiles>(std::move(call), std::move(userId));
}

}  // namespace nodetool::files
