#include "files_util.h"
#include "local_folder.h"

#include <nodetool/host_files/files.h>
#include <nodetool/net/client.h>
#include <nodetool/session/session.h>

#include <algorithm>
#include <array>
#include <filesystem>
#include <fstream>
#include <random>

namespace nodetool::files {

namespace {

using namespace detail;
namespace fs = std::filesystem;

bool loose(const std::string& projectId) { return projectId.empty() || projectId == "default"; }

// tRPC with superjson answers {"json": value}. callTrpc answers the value, a raw route the wrapper.
Json unwrapped(Json data) {
    if (data.is_object() && data.size() == 1 && data.contains("json")) return data["json"];
    return data;
}

// The row of `projectId` in a projects.list answer, or Personal's for a loose id.
const Json* findProject(const Json& rows, const std::string& projectId) {
    if (!rows.is_array()) return nullptr;
    for (const Json& row : rows) {
        if (!row.is_object()) continue;
        const bool personal = row.contains("isPersonal") && row["isPersonal"].is_boolean() && row["isPersonal"].get<bool>();
        if (loose(projectId) ? personal : stringOf(row, "id") == projectId) return &row;
    }
    return nullptr;
}

ProjectFolder folderOf(const Json& project) {
    ProjectFolder out;
    out.projectId = stringOf(project, "id");
    out.projectName = stringOf(project, "name");
    if (project.is_object() && project.contains("folder") && project["folder"].is_object()) {
        const Json& folder = project["folder"];
        out.workspaceId = stringOf(folder, "workspace_id");
        out.path = stringOf(folder, "path");
        const auto accessible = folder.find("is_accessible");
        out.accessible = accessible == folder.end() || !accessible->is_boolean() || accessible->get<bool>();
    }
    return out;
}

std::optional<DocumentFile> fileOf(const Json& file) {
    if (!file.is_object()) return std::nullopt;
    return DocumentFile{stringOf(file, "state"), stringOf(file, "path"), stringOf(file, "error")};
}

std::string parentOf(const std::string& path) {
    const auto slash = path.rfind('/');
    return slash == std::string::npos || slash == 0 ? std::string(".") : path.substr(0, slash);
}

// Maps the JSON answer of `op` with `map(Json)` on the completing thread.
template<class T, class F> Op<T> mapJson(Op<std::string> op, std::string what, F map) {
    Completion<T> out;
    auto result = out.operation();
    link(std::move(op), out, [what = std::move(what), map = std::move(map)](Result<std::string> reply, Completion<T> to) {
        if (!reply) { to.complete(reply.error()); return; }
        auto json = parsed(reply.value(), what);
        if (!json) { to.complete(json.error()); return; }
        to.complete(map(unwrapped(std::move(json).value())));
    });
    return result;
}

// Thread-safe: m_call and m_upload are immutable and thread-safe.
class ServerFiles final : public Files {
public:
    ServerFiles(Call call, Upload upload) : m_call(std::move(call)), m_upload(std::move(upload)) {}

    bool supports(std::string_view method) const override { return method != "upload" || static_cast<bool>(m_upload); }

    Op<std::optional<ProjectFolder>> folder(std::string projectId) override {
        using Answer = std::optional<ProjectFolder>;
        Completion<Answer> out;
        auto result = out.operation();
        link(m_call("projects.list", "{}", false), out,
             [call = m_call, projectId](Result<std::string> reply, Completion<Answer> to) {
                 if (!reply) { to.complete(reply.error()); return; }
                 auto rows = parsed(reply.value(), "projects.list");
                 if (!rows) { to.complete(rows.error()); return; }
                 const Json list = unwrapped(std::move(rows).value());
                 if (const Json* row = findProject(list, projectId)) { to.complete(Answer(folderOf(*row))); return; }
                 if (loose(projectId)) { to.complete(Answer()); return; }
                 // An archived project keeps its folder. A failed archived list is no project.
                 link(call("projects.archived", "{}", false), to, [projectId](Result<std::string> archived, Completion<Answer> last) {
                     if (!archived) { last.complete(Answer()); return; }
                     auto json = parsed(archived.value(), "projects.archived");
                     const Json rows = json ? unwrapped(std::move(json).value()) : Json();
                     const Json* row = findProject(rows, projectId);
                     last.complete(row ? Answer(folderOf(*row)) : Answer());
                 });
             });
        return result;
    }

    Op<std::optional<DocumentFile>> documentFile(std::string projectId, std::string type, std::string ref) override {
        const Json input = {{"id", projectId}};
        return mapJson<std::optional<DocumentFile>>(m_call("projects.documents", input.dump(), false), "projects.documents",
            [type, ref](const Json& entries) -> Result<std::optional<DocumentFile>> {
                if (!entries.is_array()) return Error{Errc::Corrupt, "the projects.documents reply is not a list", {}};
                for (const Json& entry : entries) {
                    if (stringOf(entry, "type") == type && stringOf(entry, "ref") == ref) {
                        return entry.contains("file") ? fileOf(entry["file"]) : std::nullopt;
                    }
                }
                return std::optional<DocumentFile>();
            });
    }

    Op<std::optional<DocumentRef>> documentByFile(std::string projectId, std::string path) override {
        const Json input = {{"id", projectId}, {"path", path}};
        return mapJson<std::optional<DocumentRef>>(m_call("projects.documentByFile", input.dump(), false), "projects.documentByFile",
            [](const Json& doc) -> Result<std::optional<DocumentRef>> {
                if (!doc.is_object()) return std::optional<DocumentRef>();
                return std::optional<DocumentRef>(DocumentRef{stringOf(doc, "type"), stringOf(doc, "ref"), stringOf(doc, "name")});
            });
    }

    Op<ProjectFolder> relocate(std::string projectId, std::string path) override {
        const Json input = {{"project_id", projectId}, {"path", path}};
        return mapJson<ProjectFolder>(m_call("projects.relocate", input.dump(), true), "projects.relocate",
            [](const Json& project) -> Result<ProjectFolder> {
                if (!project.is_object()) return Error{Errc::Corrupt, "the projects.relocate reply is not a project", {}};
                return folderOf(project);
            });
    }

    Op<std::optional<DocumentFile>> restoreDocumentFile(std::string type, std::string ref) override {
        const Json input = {{"type", type}, {"ref", ref}};
        return mapJson<std::optional<DocumentFile>>(m_call("projects.restoreDocumentFile", input.dump(), true),
            "projects.restoreDocumentFile", [](const Json& answer) -> Result<std::optional<DocumentFile>> {
                return answer.is_object() && answer.contains("file") ? fileOf(answer["file"]) : std::nullopt;
            });
    }

    Op<std::vector<FileEntry>> list(std::string workspaceId, std::string path) override {
        const Json input = {{"id", workspaceId}, {"path", path.empty() ? std::string(".") : path}};
        return mapJson<std::vector<FileEntry>>(m_call("workspace.listFiles", input.dump(), false), "workspace.listFiles",
            [](const Json& entries) -> Result<std::vector<FileEntry>> {
                if (!entries.is_array()) return Error{Errc::Corrupt, "the workspace.listFiles reply is not a list", {}};
                std::vector<FileEntry> out;
                out.reserve(entries.size());
                for (const Json& entry : entries) {
                    if (!entry.is_object()) continue;
                    FileEntry file;
                    file.name = stringOf(entry, "name");
                    file.path = stringOf(entry, "path");
                    file.isDir = entry.contains("is_dir") && entry["is_dir"].is_boolean() && entry["is_dir"].get<bool>();
                    if (entry.contains("size") && entry["size"].is_number()) file.size = entry["size"].get<std::int64_t>();
                    file.modifiedAt = stringOf(entry, "modified_at");
                    out.push_back(std::move(file));
                }
                return out;
            });
    }

    Op<std::string> readText(std::string workspaceId, std::string path) override {
        const Json input = {{"id", workspaceId}, {"path", path}};
        return mapJson<std::string>(m_call("workspace.readFile", input.dump(), false), "workspace.readFile",
            [](const Json& answer) -> Result<std::string> {
                if (!answer.is_object()) return Error{Errc::Corrupt, "the workspace.readFile reply is not an object", {}};
                if (answer.contains("truncated") && answer["truncated"].is_boolean() && answer["truncated"].get<bool>())
                    return Error{Errc::Invalid, "File too large", {}};
                return stringOf(answer, "content");
            });
    }

    Op<void> move(std::string projectId, std::string source, bool isDirectory, std::string directory) override {
        // assets.update with the target directory as the parent (moveEntry in the web workspaceTreeActions.ts).
        auto update = [call = m_call, projectId, directory](const std::string& id) {
            const Json input = {{"id", id}, {"parent_id", projectDirectoryId(projectId, directory)}};
            return mapJson<void>(call("assets.update", input.dump(), true), "assets.update", [](const Json&) { return Result<void>(); });
        };
        if (isDirectory) return update(projectDirectoryId(projectId, source));
        // A file is the asset whose workspace_path it is (assetOfFile on the web).
        const Json input = {{"project_id", projectId}, {"parent_id", projectDirectoryId(projectId, parentOf(source))}};
        Completion<void> out;
        auto result = out.operation();
        link(m_call("assets.list", input.dump(), false), out,
             [update, source](Result<std::string> reply, Completion<void> to) {
                 if (!reply) { to.complete(reply.error()); return; }
                 auto json = parsed(reply.value(), "assets.list");
                 if (!json) { to.complete(json.error()); return; }
                 const Json page = unwrapped(std::move(json).value());
                 if (page.is_object() && page.contains("assets") && page["assets"].is_array()) {
                     for (const Json& asset : page["assets"]) {
                         if (stringOf(asset, "workspace_path") == source) {
                             forwardInto(update(stringOf(asset, "id")), to);
                             return;
                         }
                     }
                 }
                 to.complete(Error{Errc::NotFound, source + " is not an asset, so it cannot move.", source});
             });
        return result;
    }

    Op<void> upload(std::string projectId, std::string localFile, std::string contentType, std::string directory) override {
        if (!m_upload) return failed<void>(unsupported("upload"));
        return m_upload(std::move(projectId), std::move(localFile), std::move(contentType), std::move(directory));
    }

private:
    const Call m_call;
    const Upload m_upload;
};

std::string boundaryText() {
    std::random_device random;
    std::uniform_int_distribution<int> digit(0, 15);
    std::string out = "----NodeToolFiles";
    for (int i = 0; i < 32; ++i) out += "0123456789abcdef"[digit(random)];
    return out;
}

std::string joinUrl(std::string base, std::string_view path) {
    while (!base.empty() && base.back() == '/') base.pop_back();
    return base + std::string(path);
}

// POST /api/assets as the web createAsset does: the server writes the file
// into the project's folder at `directory`. The body streams from the file.
Op<void> sessionUpload(const std::shared_ptr<session::ServerSession>& session, const std::string& projectId,
                       const std::string& localFile, const std::string& contentType, const std::string& directory) {
    if (contentType.find_first_of("\r\n\0", 0, 3) != std::string::npos) {
        return failed<void>(Error{Errc::Invalid, "Invalid content type.", {}});
    }
    auto client = session->client();
    if (!client) return failed<void>(Error{Errc::Offline, "the server session has no HTTP client", {}});
    std::error_code error;
    const fs::path path = pathOf(localFile);
    const std::string fileName = utf8Of(path.filename());
    if (!fs::is_regular_file(path, error)) return failed<void>(Error{Errc::NotFound, "Could not read " + fileName + ".", localFile});
    const auto size = fs::file_size(path, error);
    if (error) return failed<void>(Error{Errc::NotFound, "Could not read " + fileName + ".", localFile});

    // Touched only by the net::Client worker thread that runs the body reader.
    struct Body {
        std::string prefix;
        std::ifstream file;
        std::string suffix;
        std::uint64_t size = 0;
        std::uint64_t read = 0;
        std::size_t prefixAt = 0;
        std::size_t suffixAt = 0;
    };
    // Shared by the copies of the body reader, which net::Client may make.
    auto body = std::make_shared<Body>();
    body->file.open(path, std::ios::binary);
    if (!body->file) return failed<void>(Error{Errc::NotFound, "Could not read " + fileName + ".", localFile});
    const std::string boundary = boundaryText();
    const Json fields = {{"name", fileName}, {"content_type", contentType}, {"project_id", projectId}, {"directory", directory}};
    body->prefix = "--" + boundary + "\r\nContent-Disposition: form-data; name=\"json\"\r\n\r\n" + fields.dump() + "\r\n--" + boundary +
                   // The file name is in the fields. A fixed part file name avoids header injection.
                   "\r\nContent-Disposition: form-data; name=\"file\"; filename=\"upload\"\r\n" +
                   (contentType.empty() ? std::string() : "Content-Type: " + contentType + "\r\n") + "\r\n";
    body->suffix = "\r\n--" + boundary + "--\r\n";
    body->size = size;

    net::Request request;
    request.method = "POST";
    request.url = joinUrl(session->baseUrl(), "/api/assets");
    request.priority = Priority::Interactive;
    request.maxRedirects = 0;
    request.egress = session->egressPolicy();
    request.contentLength = body->prefix.size() + size + body->suffix.size();
    request.headers.push_back({"Content-Type", "multipart/form-data; boundary=" + boundary});
    if (!session->token().empty()) request.headers.push_back({"Authorization", "Bearer " + session->token()});
    request.bodyReader = [body](std::span<std::byte> out, net::StreamControl) -> net::BodyReadResult {
        auto* to = reinterpret_cast<char*>(out.data());  // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): byte buffer of the request body
        std::size_t written = 0;
        const auto copy = [&](const std::string& from, std::size_t& at) {
            const std::size_t take = std::min(out.size() - written, from.size() - at);
            std::copy_n(from.data() + at, take, to + written);
            at += take;
            written += take;
        };
        copy(body->prefix, body->prefixAt);
        if (written < out.size() && body->read < body->size) {
            const auto want = static_cast<std::streamsize>(std::min<std::uint64_t>(out.size() - written, body->size - body->read));
            body->file.read(to + written, want);
            const auto got = body->file.gcount();
            if (got <= 0) return {.bytes = 0, .eof = false, .pause = false, .abort = true};
            body->read += static_cast<std::uint64_t>(got);
            written += static_cast<std::size_t>(got);
        }
        if (body->read == body->size) copy(body->suffix, body->suffixAt);
        const bool end = body->prefixAt == body->prefix.size() && body->read == body->size && body->suffixAt == body->suffix.size();
        return {.bytes = written, .eof = end, .pause = false, .abort = false};
    };
    Completion<void> out;
    auto result = out.operation();
    link(client->send(std::move(request)), out, [name = fileName](Result<net::Response> reply, Completion<void> to) {
        if (!reply) { to.complete(reply.error()); return; }
        const int status = reply.value().head.status;
        if (status >= 200 && status < 300) { to.complete(Result<void>()); return; }
        to.complete(Error{status == 401 ? Errc::Unauthorized : Errc::Internal,
                          "Could not copy " + name + " into the project (HTTP " + std::to_string(status) + ").", {}});
    });
    return result;
}

bool keptInComponent(unsigned char c) {
    // encodeURIComponent leaves these as they are.
    return (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '-' || c == '_' || c == '.' ||
           c == '!' || c == '~' || c == '*' || c == '\'' || c == '(' || c == ')';
}

std::string encodeComponent(std::string_view text) {
    static constexpr std::array<char, 16> kHex{'0', '1', '2', '3', '4', '5', '6', '7', '8', '9', 'A', 'B', 'C', 'D', 'E', 'F'};
    std::string out;
    out.reserve(text.size());
    for (const char ch : text) {
        const auto c = static_cast<unsigned char>(ch);
        if (keptInComponent(c)) { out += ch; continue; }
        out += '%';
        out += kHex.at(c >> 4U);
        out += kHex.at(c & 0x0FU);
    }
    return out;
}

}  // namespace

std::string projectDirectoryId(std::string_view projectId, std::string_view path) {
    // The asset API spells the root "", the tree ".".
    const std::string_view directory = path == "." ? std::string_view() : path;
    return "dir:" + encodeComponent(projectId) + ":" + encodeComponent(directory);
}

std::shared_ptr<Files> server(Call call, Upload upload) {
    return std::make_shared<ServerFiles>(std::move(call), std::move(upload));
}

std::shared_ptr<Files> server(std::shared_ptr<session::ServerSession> session) {
    if (!session) return nullptr;
    // The calls share the session with the host's other groups.
    Call call = [session](std::string procedure, std::string input, bool mutation) {
        return session->callTrpc(std::move(procedure), std::move(input), mutation);
    };
    Upload upload = [session](std::string projectId, std::string localFile, std::string contentType, std::string directory) {
        return sessionUpload(session, projectId, localFile, contentType, directory);
    };
    return server(std::move(call), std::move(upload));
}

}  // namespace nodetool::files
