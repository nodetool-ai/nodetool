#pragma once

// A scripted Files group for panel tests: no network, no disk.

#include <nodetool/host_files/files.h>

#include <map>
#include <mutex>
#include <set>
#include <string>
#include <utility>
#include <vector>

namespace nodetool::files {

// Thread-safe: m_mutex guards the script and the call log. Each call
// completes at once, so its Op::then delivery comes from the receiver's
// event loop.
class FakeFiles final : public Files {
public:
    // Methods that supports() answers false for and that fail with Unsupported.
    void setUnsupported(std::set<std::string> methods);
    // The answer of folder(projectId). A project with no answer is not found.
    void setFolder(const std::string& projectId, ProjectFolder folder);
    void setDocumentFile(const std::string& projectId, const std::string& ref, DocumentFile file);
    void setDocumentByFile(const std::string& path, DocumentRef document);
    // The answer of relocate() and restoreDocumentFile().
    void setRelocated(ProjectFolder folder);
    void setRestored(DocumentFile file);
    void setListing(const std::string& workspaceId, const std::string& path, std::vector<FileEntry> entries);
    void setText(const std::string& workspaceId, const std::string& path, std::string text);
    // The next call of `method` fails with `error`.
    void failNext(const std::string& method, Error error);
    // The calls so far, in order, as "method arg arg ...".
    std::vector<std::string> calls() const;

    bool supports(std::string_view method) const override;
    Op<std::optional<ProjectFolder>> folder(std::string projectId) override;
    Op<std::optional<DocumentFile>> documentFile(std::string projectId, std::string type, std::string ref) override;
    Op<std::optional<DocumentRef>> documentByFile(std::string projectId, std::string path) override;
    Op<ProjectFolder> relocate(std::string projectId, std::string path) override;
    Op<std::optional<DocumentFile>> restoreDocumentFile(std::string type, std::string ref) override;
    Op<std::vector<FileEntry>> list(std::string workspaceId, std::string path) override;
    Op<std::string> readText(std::string workspaceId, std::string path) override;
    Op<void> move(std::string projectId, std::string source, bool isDirectory, std::string directory) override;
    Op<void> upload(std::string projectId, std::string localFile, std::string contentType,
                    std::string directory) override;

private:
    // Logs the call. The error to answer, if any: Unsupported or a scripted failure.
    std::optional<Error> take(const std::string& method, const std::string& call);

    mutable std::mutex m_mutex;
    std::set<std::string> m_unsupported;                                             // guarded by m_mutex
    std::map<std::string, ProjectFolder> m_folders;                                  // guarded by m_mutex
    std::map<std::pair<std::string, std::string>, DocumentFile> m_documentFiles;     // guarded by m_mutex
    std::map<std::string, DocumentRef> m_documents;                                  // guarded by m_mutex
    std::optional<ProjectFolder> m_relocated;                                        // guarded by m_mutex
    std::optional<DocumentFile> m_restored;                                          // guarded by m_mutex
    std::map<std::pair<std::string, std::string>, std::vector<FileEntry>> m_listings;  // guarded by m_mutex
    std::map<std::pair<std::string, std::string>, std::string> m_texts;              // guarded by m_mutex
    std::map<std::string, Error> m_failures;                                         // guarded by m_mutex
    std::vector<std::string> m_calls;                                                // guarded by m_mutex
};

}  // namespace nodetool::files
