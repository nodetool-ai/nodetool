// Files: the Local group over a fake daemon call and a temporary folder,
// and the Remote group over a fake tRPC call.
#include <nodetool/host_files/files.h>

#include <nlohmann/json.hpp>

#include <cstring>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <map>
#include <random>
#include <stdexcept>
#include <string>
#include <vector>

using namespace nodetool;
using Json = nlohmann::json;
namespace fs = std::filesystem;

namespace {

void require(bool ok, const std::string& message) {
    if (!ok) throw std::runtime_error(message);
}

// The value of a call that must answer one, or a failure named `message`.
template<class T> const T& present(const Result<std::optional<T>>& result, const std::string& message) {
    if (!result) throw std::runtime_error(message + ": " + result.error().message);
    const auto& answer = result.value();
    if (!answer) throw std::runtime_error(message + ": no answer");
    return *answer;
}

template<class T> Op<T> ready(Result<T> value) {
    Completion<T> completion;
    auto op = completion.operation();
    completion.complete(std::move(value));
    return op;
}

Bytes bytesOf(const std::string& text) {
    std::vector<std::byte> out(text.size());
    std::memcpy(out.data(), text.data(), text.size());
    return Bytes(std::move(out));
}

// A temporary folder of the test's own, removed at the end.
class TempDir {
public:
    TempDir() {
        std::random_device random;
        m_path = fs::temp_directory_path() / ("nodetool-host-files-" + std::to_string(random()));
        fs::create_directories(m_path);
    }
    ~TempDir() {
        std::error_code error;
        fs::remove_all(m_path, error);
    }
    TempDir(const TempDir&) = delete;
    TempDir& operator=(const TempDir&) = delete;
    const fs::path& path() const { return m_path; }

private:
    fs::path m_path;
};

void write(const fs::path& file, const std::string& text) {
    fs::create_directories(file.parent_path());
    std::ofstream(file, std::ios::binary) << text;
}

// The daemon's rows: rows.get, rows.list and projects.documentByFile.
struct FakeDaemon {
    std::map<std::string, Json> projects;         // by id
    std::map<std::string, Json> workspaces;       // by id
    std::map<std::string, Json> documentsByFile;  // by "projectId path"
    std::vector<std::string> calls;

    files::DaemonCall call() {
        return [this](std::string method, std::string params) -> Op<Bytes> {
            const Json in = Json::parse(params);
            const std::string kind = in.value("kind", "");
            calls.push_back(kind.empty() ? method : method + " " + kind);
            if (method == "projects.documentByFile") {
                const auto found = documentsByFile.find(in.value("id", "") + " " + in.value("path", ""));
                return ready<Bytes>(bytesOf(found == documentsByFile.end() ? "null" : found->second.dump()));
            }
            const auto& rows = kind == "project" ? projects : workspaces;
            if (method == "rows.get") {
                const auto found = rows.find(in.value("id", ""));
                return ready<Bytes>(bytesOf(found == rows.end() ? "null" : found->second.dump()));
            }
            if (method == "rows.list") {
                Json list = Json::array();
                for (const auto& [id, row] : rows) list.push_back(row);
                return ready<Bytes>(bytesOf(kind == "project" ? list.dump() : Json{{"rows", list}}.dump()));
            }
            return ready<Bytes>(Error{Errc::Unsupported, method, {}});
        };
    }
};

std::vector<std::string> pathsOf(const std::vector<FileEntry>& entries) {
    std::vector<std::string> out;
    for (const auto& entry : entries) out.push_back(entry.path + (entry.isDir ? "/" : ""));
    return out;
}

std::string joined(const std::vector<std::string>& items) {
    std::string out;
    for (const auto& item : items) out += (out.empty() ? "" : ",") + item;
    return out;
}

// A folder with every kind of entry the listing filters.
struct Fixture {
    TempDir root;
    TempDir outside;
    FakeDaemon daemon;
    std::shared_ptr<Files> files;
    Fixture() {
        const fs::path& r = root.path();
        write(r / "b.txt", "bee");
        write(r / ".hidden", "dot files are listed");
        write(r / "sub" / "clip.timeline.json", R"({"name":"clip"})");
        write(r / ".nodetool" / "project.json", "{}");
        write(r / "nested" / ".nodetool" / "project.json", "{}");
        write(r / "nested" / "theirs.txt", "of another project");
        write(r / "declared" / "theirs.txt", "of a folder the database names");
        write(outside.path() / "secret.txt", "outside");
        fs::create_directory_symlink(outside.path(), r / "away");
        fs::create_directory_symlink(r / "sub", r / "inside");
        fs::create_directory_symlink(r / "declared", r / "declared-link");
        fs::create_symlink(r / "declared" / "theirs.txt", r / "declared-file-link.txt");
        fs::create_symlink(outside.path() / "secret.txt", r / "secret-link.txt");
        daemon.workspaces["w1"] = {{"id", "w1"}, {"path", r.string()}};
        daemon.workspaces["w2"] = {{"id", "w2"}, {"path", (r / "declared").string()}};
        files = files::local(daemon.call(), "1");
    }
};

void localList() {
    Fixture f;
    auto root = files::local(f.daemon.call(), "1")->list("w1", ".").wait();
    require(root.has_value(), "the root lists: " + (root ? std::string() : root.error().message));
    const auto& rootEntries = root.value();
    require(joined(pathsOf(rootEntries)) == ".hidden,b.txt,sub/",
            "the root has no .nodetool, nested folder, declared folder or link: " + joined(pathsOf(rootEntries)));
    const auto& file = rootEntries.at(1);
    require(file.name == "b.txt" && file.size == 3 && file.modifiedAt.size() == 24 && file.modifiedAt.back() == 'Z',
            "a file has its name, size and ISO time: " + file.modifiedAt);
    require(rootEntries.at(2).modifiedAt == "1970-01-01T00:00:00.000Z" && rootEntries.at(2).size == 0, "a directory has time 0 and size 0");
    auto sub = f.files->list("w1", "sub").wait();
    require(sub && joined(pathsOf(sub.value())) == "sub/clip.timeline.json", "a directory lists with paths from the root");
    auto empty = f.files->list("w1", "").wait();
    require(empty && empty.value().size() == rootEntries.size(), "an empty path is the root");
    auto text = f.files->readText("w1", "sub/clip.timeline.json").wait();
    require(text && text.value() == R"({"name":"clip"})", "readText answers the file");
}

void localRefuse() {
    Fixture f;
    const auto refused = [&](const std::string& path, Errc code, const std::string& part) {
        auto answer = f.files->list("w1", path).wait();
        require(!answer, path + " is refused");
        require(answer.error().code == code && answer.error().message.find(part) != std::string::npos,
                path + ": " + answer.error().message);
    };
    refused("..", Errc::NotGranted, "Path traversal not allowed");
    refused("sub/../..", Errc::NotGranted, "Path traversal not allowed");
    refused("away", Errc::NotGranted, "Path traversal not allowed");
    refused(".nodetool", Errc::NotGranted, "reserves for its own files");
    refused("sub/.NodeTool", Errc::NotGranted, "reserves for its own files");
    refused("nested", Errc::NotGranted, "folder of another project");
    refused("declared", Errc::NotGranted, "folder of another project");
    refused("declared-link", Errc::NotGranted, "folder of another project");
    refused("/etc", Errc::Invalid, "Absolute paths not allowed");
    refused("missing", Errc::NotFound, "Directory not found");
    auto unknown = f.files->list("w9", ".").wait();
    require(!unknown && unknown.error().code == Errc::NotFound && unknown.error().message == "Workspace not found",
            "an unknown folder is not found");
    auto reserved = f.files->readText("w1", ".nodetool/project.json").wait();
    require(!reserved && reserved.error().code == Errc::NotGranted, "readText refuses .nodetool");
    auto linked = f.files->readText("w1", "secret-link.txt").wait();
    require(!linked && linked.error().code == Errc::NotGranted, "readText refuses a link out of the folder");
    auto declaredViaDirLink = f.files->readText("w1", "declared-link/theirs.txt").wait();
    require(!declaredViaDirLink && declaredViaDirLink.error().code == Errc::NotGranted,
            "readText refuses a file inside a declared nested project via directory symlink");
    auto declaredViaFileLink = f.files->readText("w1", "declared-file-link.txt").wait();
    require(!declaredViaFileLink && declaredViaFileLink.error().code == Errc::NotGranted,
            "readText refuses a file inside a declared nested project via file symlink");
}

void localFolder() {
    Fixture f;
    f.daemon.projects["p1"] = {{"id", "p1"}, {"name", "Clips"}, {"kind", "timeline"}, {"workspace_id", "w1"}};
    f.daemon.projects["personal:1"] = {{"id", "personal:1"}, {"name", "Personal"}, {"kind", "personal"}, {"workspace_id", "w2"}};
    f.daemon.projects["p3"] = {{"id", "p3"}, {"name", "Cloud"}, {"kind", "timeline"}, {"workspace_id", nullptr}};
    f.daemon.projects["p4"] = {{"id", "p4"}, {"name", "Gone"}, {"kind", "timeline"}, {"workspace_id", "w4"}};
    f.daemon.workspaces["w4"] = {{"id", "w4"}, {"path", (f.root.path() / "not-there").string()}};

    const auto clips = present(f.files->folder("p1").wait(), "p1 has a folder");
    require(clips.projectId == "p1" && clips.projectName == "Clips" && clips.workspaceId == "w1" &&
                clips.path == f.root.path().string() && clips.accessible,
            "the folder of p1: " + clips.path);
    for (const std::string loose : {"", "default"}) {
        const auto personal = present(f.files->folder(loose).wait(), "a loose document has a folder");
        require(personal.projectId == "personal:1" && personal.workspaceId == "w2", "a loose document is in Personal");
    }
    const auto cloud = present(f.files->folder("p3").wait(), "p3 is found");
    require(cloud.workspaceId.empty(), "a project with no folder has no workspace");
    const auto gone = present(f.files->folder("p4").wait(), "p4 is found");
    require(!gone.accessible, "a folder that is not there is not accessible");
    auto missing = f.files->folder("p9").wait();
    require(missing && !missing.value().has_value(), "an unknown project is not found");
}

void localUnsupported() {
    Fixture f;
    f.daemon.documentsByFile["p1 sub/clip.timeline.json"] = {{"type", "timeline"}, {"ref", "t1"}, {"name", "Clip"}};
    for (const char* method : {"documentFile", "relocate", "restoreDocumentFile", "move", "upload"}) {
        require(!f.files->supports(method), std::string(method) + " is not served locally");
    }
    for (const char* method : {"folder", "documentByFile", "list", "readText"}) {
        require(f.files->supports(method), std::string(method) + " is served");
    }
    auto moved = f.files->move("p1", "b.txt", false, "sub").wait();
    require(!moved && moved.error().code == Errc::Unsupported, "move is Unsupported");
    auto uploaded = f.files->upload("p1", (f.root.path() / "b.txt").string(), "text/plain", ".").wait();
    require(!uploaded && uploaded.error().code == Errc::Unsupported, "upload is Unsupported");
    const auto foundDoc = present(f.files->documentByFile("p1", "sub/clip.timeline.json").wait(), "documentByFile finds linked document");
    require(foundDoc.type == "timeline" && foundDoc.ref == "t1" && foundDoc.name == "Clip", "documentByFile maps the document");
    auto missingDoc = f.files->documentByFile("p1", "sub/other.timeline.json").wait();
    require(missingDoc && !missingDoc.value().has_value(), "documentByFile returns nullopt for unlinked file");
    write(f.root.path() / "big.json", std::string(static_cast<std::size_t>(kMaxTextFileBytes) + 1, 'x'));
    auto big = f.files->readText("w1", "big.json").wait();
    require(!big && big.error().code == Errc::Invalid && big.error().message == "File too large", "readText refuses a large file");
    require(f.daemon.calls.empty() || f.daemon.calls.back() == "rows.list workspace", "only the reads call the daemon");
}

void serverShapes() {
    std::vector<std::string> calls;
    std::map<std::string, std::string> answers{
        {"projects.list", R"([{"id":"personal:1","name":"Personal","isPersonal":true,"folder":{"workspace_id":"w1","path":"/p","is_accessible":true}},)"
                          R"({"id":"p1","name":"Clips","isPersonal":false,"folder":{"workspace_id":"w2","path":"/c","is_accessible":false}}])"},
        {"projects.archived", R"([{"id":"p2","name":"Old","isPersonal":false}])"},
        {"projects.documents", R"([{"type":"timeline","ref":"t1","file":{"state":"missing","path":"a.timeline.json"}}])"},
        {"projects.documentByFile", R"({"type":"timeline","ref":"t1","name":"A"})"},
        {"workspace.listFiles", R"([{"name":"a","path":"a","size":0,"is_dir":true,"modified_at":"1970-01-01T00:00:00.000Z"},)"
                                R"({"name":"b.txt","path":"b.txt","size":3,"is_dir":false,"modified_at":"2026-01-01T00:00:00.000Z"}])"},
        {"workspace.readFile", R"({"content":"big","size":9000000,"truncated":true})"},
        {"assets.list", R"({"assets":[{"id":"a1","workspace_path":"sub/b.txt"}]})"},
        {"assets.update", R"({"id":"a1"})"},
    };
    auto files = files::server([&](std::string procedure, std::string input, bool mutation) {
        calls.push_back(procedure + (mutation ? "!" : "") + " " + input);
        const auto found = answers.find(procedure);
        return ready<std::string>(found == answers.end() ? Result<std::string>(Error{Errc::NotFound, procedure, {}})
                                                         : Result<std::string>(found->second));
    });
    const auto personal = present(files->folder("").wait(), "a loose document has a folder");
    require(personal.projectId == "personal:1" && personal.workspaceId == "w1", "a loose document is in Personal");
    const auto clips = present(files->folder("p1").wait(), "p1 is found");
    require(!clips.accessible && clips.path == "/c", "is_accessible maps to accessible");
    const auto old = present(files->folder("p2").wait(), "an archived project counts");
    require(old.projectName == "Old" && old.workspaceId.empty(), "an archived project keeps its name");
    require(calls.back() == "projects.archived {}", "the archived list is asked only for a missing project");
    const auto file = present(files->documentFile("p1", "timeline", "t1").wait(), "the timeline has a file");
    require(file.state == "missing", "the timeline's file state");
    auto none = files->documentFile("p1", "timeline", "t9").wait();
    require(none && !none.value().has_value(), "a document with no entry has no file");
    const auto doc = present(files->documentByFile("p1", "a.timeline.json").wait(), "documentByFile finds the document");
    require(doc.ref == "t1" && doc.name == "A", "documentByFile maps the document");
    auto listed = files->list("w1", ".").wait();
    require(listed && joined(pathsOf(listed.value())) == "a/,b.txt" && listed.value().at(1).size == 3, "listFiles maps the entries");
    require(calls.back() == R"(workspace.listFiles {"id":"w1","path":"."})", "listFiles asks with the server's input: " + calls.back());
    auto text = files->readText("w1", "big.json").wait();
    require(!text && text.error().message == "File too large", "a truncated read is too large");
    auto moved = files->move("p1", "sub/b.txt", false, ".").wait();
    require(moved.has_value(), "a file moves");
    require(calls.at(calls.size() - 2) == R"(assets.list {"parent_id":"dir:p1:sub","project_id":"p1"})", "the file's asset is looked up: " + calls.at(calls.size() - 2));
    require(calls.back() == R"(assets.update! {"id":"a1","parent_id":"dir:p1:"})", "the asset moves to the root: " + calls.back());
    require(!files->supports("upload"), "a server group without an upload does not upload");
    auto uploaded = files->upload("p1", "/x", "text/plain", ".").wait();
    require(!uploaded && uploaded.error().code == Errc::Unsupported, "upload is Unsupported without an upload");
    require(files::projectDirectoryId("p 1", "a/b c") == "dir:p%201:a%2Fb%20c", "the directory id encodes as encodeURIComponent");
}

}  // namespace

int main(int argc, char** argv) {
    try {
        const std::string which = argc > 1 ? argv[1] : "";
        if (which == "local-list") localList();
        else if (which == "local-refuse") localRefuse();
        else if (which == "local-folder") localFolder();
        else if (which == "local-unsupported") localUnsupported();
        else if (which == "server-shapes") serverShapes();
        else { std::cerr << "unknown case " << which << "\n"; return 2; }
        std::cout << "ok " << which << "\n";
        return 0;
    } catch (const std::exception& e) {
        std::cerr << "FAIL: " << e.what() << "\n";
        return 1;
    }
}
