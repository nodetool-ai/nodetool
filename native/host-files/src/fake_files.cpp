#include "files_util.h"

#include <nodetool/host_files/files_fake.h>

namespace nodetool::files {

using detail::done;
using detail::failed;

void FakeFiles::setUnsupported(std::set<std::string> methods) {
    std::lock_guard lock(m_mutex);
    m_unsupported = std::move(methods);
}
void FakeFiles::setFolder(const std::string& projectId, ProjectFolder folder) {
    std::lock_guard lock(m_mutex);
    m_folders[projectId] = std::move(folder);
}
void FakeFiles::setDocumentFile(const std::string& projectId, const std::string& ref, DocumentFile file) {
    std::lock_guard lock(m_mutex);
    m_documentFiles[{projectId, ref}] = std::move(file);
}
void FakeFiles::setDocumentByFile(const std::string& path, DocumentRef document) {
    std::lock_guard lock(m_mutex);
    m_documents[path] = std::move(document);
}
void FakeFiles::setRelocated(ProjectFolder folder) {
    std::lock_guard lock(m_mutex);
    m_relocated = std::move(folder);
}
void FakeFiles::setRestored(DocumentFile file) {
    std::lock_guard lock(m_mutex);
    m_restored = std::move(file);
}
void FakeFiles::setListing(const std::string& workspaceId, const std::string& path, std::vector<FileEntry> entries) {
    std::lock_guard lock(m_mutex);
    m_listings[{workspaceId, path}] = std::move(entries);
}
void FakeFiles::setText(const std::string& workspaceId, const std::string& path, std::string text) {
    std::lock_guard lock(m_mutex);
    m_texts[{workspaceId, path}] = std::move(text);
}
void FakeFiles::failNext(const std::string& method, Error error) {
    std::lock_guard lock(m_mutex);
    m_failures.insert_or_assign(method, std::move(error));
}
std::vector<std::string> FakeFiles::calls() const {
    std::lock_guard lock(m_mutex);
    return m_calls;
}

bool FakeFiles::supports(std::string_view method) const {
    std::lock_guard lock(m_mutex);
    return !m_unsupported.contains(std::string(method));
}

std::optional<Error> FakeFiles::take(const std::string& method, const std::string& call) {
    std::lock_guard lock(m_mutex);
    m_calls.push_back(method + (call.empty() ? "" : " " + call));
    if (m_unsupported.contains(method)) return detail::unsupported(method);
    const auto failure = m_failures.find(method);
    if (failure == m_failures.end()) return std::nullopt;
    Error error = std::move(failure->second);
    m_failures.erase(failure);
    return error;
}

Op<std::optional<ProjectFolder>> FakeFiles::folder(std::string projectId) {
    if (auto error = take("folder", projectId)) return failed<std::optional<ProjectFolder>>(std::move(*error));
    std::lock_guard lock(m_mutex);
    const auto found = m_folders.find(projectId);
    return done<std::optional<ProjectFolder>>(found == m_folders.end() ? std::nullopt : std::optional(found->second));
}

Op<std::optional<DocumentFile>> FakeFiles::documentFile(std::string projectId, std::string type, std::string ref) {
    if (auto error = take("documentFile", projectId + " " + type + " " + ref)) return failed<std::optional<DocumentFile>>(std::move(*error));
    std::lock_guard lock(m_mutex);
    const auto found = m_documentFiles.find({projectId, ref});
    return done<std::optional<DocumentFile>>(found == m_documentFiles.end() ? std::nullopt : std::optional(found->second));
}

Op<std::optional<DocumentRef>> FakeFiles::documentByFile(std::string projectId, std::string path) {
    if (auto error = take("documentByFile", projectId + " " + path)) return failed<std::optional<DocumentRef>>(std::move(*error));
    std::lock_guard lock(m_mutex);
    const auto found = m_documents.find(path);
    return done<std::optional<DocumentRef>>(found == m_documents.end() ? std::nullopt : std::optional(found->second));
}

Op<ProjectFolder> FakeFiles::relocate(std::string projectId, std::string path) {
    if (auto error = take("relocate", projectId + " " + path)) return failed<ProjectFolder>(std::move(*error));
    std::lock_guard lock(m_mutex);
    if (!m_relocated) return failed<ProjectFolder>(Error{Errc::NotFound, "no relocated folder scripted", {}});
    return done<ProjectFolder>(*m_relocated);
}

Op<std::optional<DocumentFile>> FakeFiles::restoreDocumentFile(std::string type, std::string ref) {
    if (auto error = take("restoreDocumentFile", type + " " + ref)) return failed<std::optional<DocumentFile>>(std::move(*error));
    std::lock_guard lock(m_mutex);
    return done<std::optional<DocumentFile>>(m_restored);
}

Op<std::vector<FileEntry>> FakeFiles::list(std::string workspaceId, std::string path) {
    if (auto error = take("list", workspaceId + " " + path)) return failed<std::vector<FileEntry>>(std::move(*error));
    std::lock_guard lock(m_mutex);
    const auto found = m_listings.find({workspaceId, path});
    if (found == m_listings.end()) return failed<std::vector<FileEntry>>(Error{Errc::NotFound, "Directory not found", path});
    return done<std::vector<FileEntry>>(found->second);
}

Op<std::string> FakeFiles::readText(std::string workspaceId, std::string path) {
    if (auto error = take("readText", workspaceId + " " + path)) return failed<std::string>(std::move(*error));
    std::lock_guard lock(m_mutex);
    const auto found = m_texts.find({workspaceId, path});
    if (found == m_texts.end()) return failed<std::string>(Error{Errc::NotFound, "File not found", path});
    return done<std::string>(found->second);
}

Op<void> FakeFiles::move(std::string projectId, std::string source, bool isDirectory, std::string directory) {
    if (auto error = take("move", projectId + " " + source + (isDirectory ? " dir " : " file ") + directory)) return failed<void>(std::move(*error));
    return done<void>(Result<void>());
}

Op<void> FakeFiles::upload(std::string projectId, std::string localFile, std::string contentType, std::string directory) {
    if (auto error = take("upload", projectId + " " + localFile + " " + contentType + " " + directory)) return failed<void>(std::move(*error));
    return done<void>(Result<void>());
}

}  // namespace nodetool::files
