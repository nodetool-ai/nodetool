#include "asset_manage.h"

#include "asset_reference_store.h"

#include "gap_files.h"
#include "gap_names.h"
#include "store_common.h"

#include "nodetool/daemon/transport.h"
#include "nodetool/daemon/wire/paths.h"

#include <algorithm>
#include <array>
#include <cstdio>
#include <map>
#include <optional>
#include <set>
#include <string>
#include <utility>
#include <vector>

namespace nodetool::daemon::server::assetmanage {
namespace {

namespace fs = std::filesystem;
using Json = nlohmann::json;
using Ordered = nlohmann::ordered_json;
using savesql::Row;
using savesql::Statement;
using store::Refusal;
using store::refuse;
using wire::ErrorCode;

// The directory a relinked copy of a file in another project's folder goes to (IMPORTED_DIRECTORY).
constexpr std::string_view kImportedDir = "Imported";
// claimFile of project-asset.ts tries this many suffixes.
constexpr int kMaxFileSuffix = 100000;
constexpr std::string_view kFolderUnreachable = "The project folder cannot be reached";

// ---- text ------------------------------------------------------------------

bool isSpace(char c) noexcept { return c == ' ' || c == '\t' || c == '\n' || c == '\r' || c == '\f' || c == '\v'; }

std::string trimmed(const std::string& text) {
    std::size_t begin = 0;
    std::size_t end = text.size();
    while (begin < end && isSpace(text[begin])) ++begin;
    while (end > begin && isSpace(text[end - 1])) --end;
    return text.substr(begin, end - begin);
}

const std::string& lowerCopy(const std::string& text, std::string& out) {
    out = gapnames::lower(text);
    return out;
}

bool sameLower(const std::string& a, const std::string& b) {
    std::string x;
    std::string y;
    return lowerCopy(a, x) == lowerCopy(b, y);
}

// encodeURIComponent of JavaScript, over UTF-8 bytes.
std::string encodeComponent(const std::string& text) {
    static constexpr std::string_view kKept = "-_.!~*'()";
    std::string out;
    for (const char c : text) {
        const auto byte = static_cast<unsigned char>(c);
        const bool plain = (byte >= 'a' && byte <= 'z') || (byte >= 'A' && byte <= 'Z') || (byte >= '0' && byte <= '9') ||
                           kKept.find(c) != std::string_view::npos;
        if (plain) {
            out.push_back(c);
            continue;
        }
        std::array<char, 4> hex{};
        (void)std::snprintf(hex.data(), hex.size(), "%%%02X", static_cast<unsigned>(byte));
        out += hex.data();
    }
    return out;
}

int hexValue(char c) noexcept {
    if (c >= '0' && c <= '9') return c - '0';
    if (c >= 'a' && c <= 'f') return c - 'a' + 10;
    if (c >= 'A' && c <= 'F') return c - 'A' + 10;
    return -1;
}

// decodeURIComponent of JavaScript. Nullopt: a malformed escape.
std::optional<std::string> decodeComponent(std::string_view text) {
    std::string out;
    for (std::size_t i = 0; i < text.size(); ++i) {
        if (text[i] != '%') {
            out.push_back(text[i]);
            continue;
        }
        if (i + 2 >= text.size()) return std::nullopt;
        const int high = hexValue(text[i + 1]);
        const int low = hexValue(text[i + 2]);
        if (high < 0 || low < 0) return std::nullopt;
        out.push_back(static_cast<char>((static_cast<unsigned>(high) << 4U) | static_cast<unsigned>(low)));
        i += 2;
    }
    return out;
}

// ---- directories of a project folder (packages/protocol/src/project-directories.ts) ----

struct DirectoryRef {
    std::string projectId;
    std::string path;
};

std::string projectDirectoryId(const std::string& projectId, const std::string& path) {
    return "dir:" + encodeComponent(projectId) + ":" + encodeComponent(path);
}

// directoryFolderId: the project root is the home folder, whose id is the user id.
std::string directoryFolderId(const std::string& userId, const std::string& projectId, const std::string& path) {
    return path.empty() ? userId : projectDirectoryId(projectId, path);
}

std::optional<DirectoryRef> parseDirectoryId(const std::string& id) {
    if (!id.starts_with("dir:")) return std::nullopt;
    const std::string rest = id.substr(4);
    const std::size_t colon = rest.find(':');
    if (colon == std::string::npos || colon == 0) return std::nullopt;
    auto projectId = decodeComponent(std::string_view(rest).substr(0, colon));
    auto path = decodeComponent(std::string_view(rest).substr(colon + 1));
    if (!projectId || !path || projectId->empty() || path->starts_with('/') || path->ends_with('/')) return std::nullopt;
    return DirectoryRef{std::move(*projectId), std::move(*path)};
}

bool listsByDirectory(const std::string& projectId) { return !projectId.empty() && projectId != "default"; }

std::string parentDirectory(const std::string& path) {
    const std::size_t slash = path.rfind('/');
    return slash == std::string::npos ? std::string() : path.substr(0, slash);
}

std::string directoryName(const std::string& path) {
    const std::size_t slash = path.rfind('/');
    return slash == std::string::npos ? path : path.substr(slash + 1);
}

std::string joinDirectory(const std::string& directory, const std::string& name) { return directory.empty() ? name : directory + "/" + name; }

bool isWithinDirectory(const std::string& path, const std::string& directory) {
    return directory.empty() || path == directory || path.starts_with(directory + "/");
}

// `path` with its leading `from` replaced by `to`.
std::string remap(const std::string& path, const std::string& from, const std::string& to) {
    return path == from ? to : to + path.substr(from.size());
}

bool windowsDeviceName(const std::string& head) {
    const std::string name = gapnames::lower(head);
    if (name == "con" || name == "prn" || name == "aux" || name == "nul") return true;
    return name.size() == 4 && (name.starts_with("com") || name.starts_with("lpt")) && name[3] >= '1' && name[3] <= '9';
}

// portableDirectoryName of the protocol.
std::string portableDirectoryName(const std::string& segment) {
    std::string replaced = segment;
    for (char& c : replaced) {
        const auto byte = static_cast<unsigned char>(c);
        if (byte < 0x20 || byte == 0x7F || std::string_view("<>:\"/\\|?*").find(c) != std::string_view::npos) c = '-';
    }
    std::size_t end = replaced.size();
    while (end > 0 && (replaced[end - 1] == '.' || replaced[end - 1] == ' ')) --end;
    const std::string cleaned = replaced.substr(0, end);
    if (cleaned.empty()) return "_";
    const std::size_t dot = cleaned.find('.');
    const std::string head = dot == std::string::npos ? cleaned : cleaned.substr(0, dot);
    return windowsDeviceName(head) ? head + "-folder" + cleaned.substr(head.size()) : cleaned;
}

std::string folderNameAsDirectory(const std::string& name) { return portableDirectoryName(trimmed(name)); }

// Names the asset browser never shows, besides dot-directories.
bool isHiddenDirectory(const std::string& name) { return name.starts_with('.') || name == "node_modules"; }

std::string hiddenNameMessage(const std::string& name) { return "\"" + name + "\" is a hidden name. Folder names cannot start with a dot."; }

// Workspace.key of runtime-core: `path` as a key of the folder. Nullopt: it
// leaves the folder, is empty, or names .nodetool at any depth.
std::optional<std::string> workspaceKey(const std::string& path) {
    std::string unified = path;
    std::replace(unified.begin(), unified.end(), '\\', '/');
    std::vector<std::string> parts;
    std::size_t start = 0;
    while (start <= unified.size()) {
        const std::size_t slash = std::min(unified.find('/', start), unified.size());
        const std::string part = unified.substr(start, slash - start);
        start = slash + 1;
        if (part.empty() || part == ".") continue;
        if (part == "..") {
            if (parts.empty()) return std::nullopt;
            parts.pop_back();
            continue;
        }
        if (gapnames::lower(part) == ".nodetool") return std::nullopt;
        parts.push_back(part);
    }
    if (parts.empty()) return std::nullopt;
    std::string key = parts.front();
    for (std::size_t i = 1; i < parts.size(); ++i) key += "/" + parts[i];
    return key;
}

// The refusal of Workspace.key, by the error it throws.
Refusal keyRefusal(const std::string& path) {
    const bool reserved = std::invoke([&] {
        std::string unified = path;
        std::replace(unified.begin(), unified.end(), '\\', '/');
        return gapnames::lower("/" + unified + "/").find("/.nodetool/") != std::string::npos;
    });
    return refuse(ErrorCode::Validation, reserved ? "Path '" + path + "' is inside .nodetool/, which NodeTool reserves for its own files. Choose another folder."
                                                  : "Path '" + path + "' is outside the workspace");
}

// The path of the key `key` under `root`. A key that leaves the folder is refused.
fs::path underRoot(const fs::path& root, const std::string& key) {
    auto path = gapnames::pathUnder(root, key);
    if (!path) throw keyRefusal(key);
    return std::move(*path);
}

// splitPath of project-asset.ts.
struct SplitPath {
    std::string directory;
    std::string stem;
    std::string extension;
};

SplitPath splitPath(const std::string& path) {
    const std::size_t slash = path.rfind('/');
    const std::string directory = slash == std::string::npos ? std::string() : path.substr(0, slash);
    const std::string fileName = slash == std::string::npos ? path : path.substr(slash + 1);
    const std::size_t dot = fileName.rfind('.');
    if (dot != std::string::npos && dot > 0) return {directory, fileName.substr(0, dot), fileName.substr(dot + 1)};
    return {directory, fileName, ""};
}

// ---- rows ------------------------------------------------------------------

// One row of nodetool_assets, as the writes here read it. A value.
struct Asset {
    std::string id;
    std::string userId;
    std::string projectId;
    std::optional<std::string> parentId;
    std::string name;
    std::string contentType;
    std::string updatedAt;
    std::optional<std::string> metadata;
    std::optional<std::string> workspacePath;
    std::optional<std::string> externalPath;
    bool favorite = false;
    std::optional<std::int64_t> size;

    bool isFolder() const { return contentType == "folder"; }
    // Boolean(asset.workspace_path) of the server.
    bool hasProjectFile() const { return workspacePath && !workspacePath->empty(); }
    bool isExternal() const { return externalPath && !externalPath->empty(); }
    // The workspace path, "" for none.
    std::string file() const { return workspacePath.value_or(std::string()); }
};

Asset assetOf(const Row& row) {
    Asset asset;
    asset.id = savesql::textOf(row, "id");
    asset.userId = savesql::textOf(row, "user_id");
    asset.projectId = savesql::textOf(row, "project_id");
    asset.parentId = savesql::optionalText(row, "parent_id");
    asset.name = savesql::textOf(row, "name");
    asset.contentType = savesql::textOf(row, "content_type");
    asset.updatedAt = savesql::textOf(row, "updated_at");
    asset.metadata = savesql::optionalText(row, "metadata");
    asset.workspacePath = savesql::optionalText(row, "workspace_path");
    asset.externalPath = savesql::optionalText(row, "external_path");
    asset.favorite = savesql::integerOf(row, "favorite") != 0;
    if (const auto size = savesql::cellOf(row, "size"); !std::holds_alternative<std::nullptr_t>(size)) asset.size = savesql::integerOf(row, "size");
    return asset;
}

// Asset.find: the full id or an exact 12-character prefix with one match.
std::optional<Asset> findAsset(sqlite3* db, const std::string& userId, const std::string& id) {
    if (id.empty()) return std::nullopt;
    auto found = store::findOwned(db, "nodetool_assets", userId, id);
    if (found.refusal) throw std::move(*found.refusal);
    if (!found.row) return std::nullopt;
    return assetOf(*found.row);
}

std::vector<Asset> selectAssets(sqlite3* db, const std::string& sql, const std::vector<std::string>& values) {
    Statement query(db, sql);
    for (const auto& value : values) query.text(value);
    std::vector<Asset> out;
    while (query.row()) out.push_back(assetOf(query.all()));
    store::requireOk(db, query, "the read of the assets");
    return out;
}

Ordered metadataOf(const std::optional<std::string>& stored) {
    if (!stored) return nullptr;
    Ordered parsed = Ordered::parse(*stored, nullptr, false);
    return parsed.is_discarded() ? Ordered(nullptr) : parsed;
}

void execute(sqlite3* db, const std::string& sql, const std::vector<savesql::Cell>& values, std::string_view what) {
    Statement statement(db, sql);
    for (const auto& value : values) statement.cell(value);
    if (!statement.done()) throw refuse(ErrorCode::Internal, std::string(what) + " was not written: " + sqlite3_errmsg(db));
}

bool tableExists(sqlite3* db, const char* table) {
    Statement query(db, "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?");
    return query.text(table).row();
}

// Asset.systemEntityRefusal: a shipped style preset is never changed.
void refuseSystem(const Asset& asset) {
    const Ordered metadata = metadataOf(asset.metadata);
    if (!metadata.is_object()) return;
    const auto system = metadata.find("system");
    if (system == metadata.end() || !system->is_boolean() || !system->get<bool>()) return;
    throw refuse(ErrorCode::Validation, "\"" + (asset.name.empty() ? asset.id : asset.name) +
                                            "\" is a shipped style preset and cannot be changed. Use \"Add your own style\" to make an editable copy.");
}

// isOwnProject of the router: Personal by its alias, or a live project row of the user.
bool ownsProject(sqlite3* db, const std::string& userId, const std::string& projectId) {
    if (projectId == "personal:" + userId) return true;
    Statement query(db, "SELECT 1 FROM projects WHERE id = ? AND user_id = ? AND deleted_at IS NULL");
    return query.text(projectId).text(userId).row();
}

// ---- one write -------------------------------------------------------------

// The state of one write. Gap store worker thread only.
class Write {
public:
    Write(sqlite3* db, const fs::path& assetsDir, const GapRequest& request)
        : m_db(db), m_assetsDir(assetsDir), m_userId(request.userId), m_params(request.params), m_scope(store::Scope::of(request.params)),
          m_trusted(request.trusted), m_drafts(request.drafts.get()) {}

    GapOutcome run(std::string_view method);

private:
    struct LegacyFolder {
        std::string name;
        std::optional<std::string> parentId;
    };

    // The rows and the folder of one project, read once per write (ProjectDirectoryIndex).
    struct Index {
        std::string projectId;
        // The project folder, canonical. Nullopt: it cannot be reached.
        std::optional<fs::path> root;
        // The project folder. Throws Unavailable when it cannot be reached.
        const fs::path& folder() const {
            if (!root) throw refuse(ErrorCode::Unavailable, std::string(kFolderUnreachable));
            return *root;
        }
        // The lower-cased keys of the other workspace folders of the user inside `root`.
        std::set<std::string> declared;
        // Every folder row of the user, by id: the resolver's map.
        std::map<std::string, LegacyFolder> folders;
        // The rows of the project that are not folders.
        std::vector<Asset> assets;
        // The folder rows of the project, with the path each stands for.
        std::vector<std::pair<Asset, std::string>> folderRows;
    };

    // A copy of a file this write made, and the file it replaces. Undone
    // unless committed: the copy leaves. Committed: the replaced file leaves.
    struct FileChange {
        fs::path from;
        fs::path copy;
    };
    class FileChanges {
    public:
        FileChanges() = default;
        FileChanges(const FileChanges&) = delete;
        FileChanges& operator=(const FileChanges&) = delete;
        ~FileChanges() {
            if (m_committed) return;
            for (auto it = m_changes.rbegin(); it != m_changes.rend(); ++it) gapfiles::removeFile(it->copy);
        }
        void add(fs::path from, fs::path copy) { m_changes.push_back({std::move(from), std::move(copy)}); }
        void commit() {
            m_committed = true;
            for (const auto& change : m_changes) {
                if (!change.from.empty()) gapfiles::removeFile(change.from);
            }
        }

    private:
        std::vector<FileChange> m_changes;
        bool m_committed = false;
    };

    // The methods.
    GapOutcome createFolder();
    GapOutcome update();
    GapOutcome updateDirectory(const DirectoryRef& ref);
    GapOutcome remove();
    GapOutcome relink();

    // Reads and checks.
    void requireScope(const std::string& projectId, const std::string& what) const;
    Asset requireAsset(const std::string& id);
    std::optional<std::string> optionalString(const char* key) const;
    Index loadIndex(const std::string& projectId) const;
    std::optional<fs::path> projectRoot(const std::string& projectId) const;
    std::set<std::string> declaredNested(const fs::path& root) const;
    std::string pathOfFolder(const Index& index, const std::string& id, std::set<std::string>& seen) const;
    std::string directoryOfParent(const Index& index, const std::optional<std::string>& parentId) const;
    std::string directoryOf(const Index& index, const Asset& asset) const;
    std::set<std::string> rowDirectories(const Index& index) const;
    bool directoryExists(const Index& index, const std::string& path) const;
    std::optional<std::string> directoryOfNewParent(const std::string& projectId, const std::string& parentId) const;
    std::string resolveValidParent(const Asset& asset, const std::string& parentId) const;

    // Nested folders: the folder of another project inside this one.
    static bool isNested(const Index& index, const std::string& key);
    static bool holds(const Index& index, const std::string& key);
    static bool covers(const Index& index, const std::string& key);
    static bool holdsReserved(const Index& index, const std::string& key);

    // Files.
    std::string claimFile(const Index& index, const std::string& projectId, const std::string& directory, const std::string& stem,
                          const std::string& extension, const fs::path& source) const;
    std::optional<std::string> relocate(const Index& index, Asset& asset, const SplitPath& to, Ordered& metadata, FileChanges& changes) const;
    std::string createProjectDirectory(const Index& index, const std::string& parent, const std::string& name) const;
    std::string moveProjectDirectory(const std::string& projectId, const std::string& from, const std::string& to);
    std::vector<std::string> deleteProjectDirectory(const DirectoryRef& ref);
    void collectFolderTree(const Asset& folder, std::set<std::string>& visited, std::vector<Asset>& tree);
    void requireDeletable(const Asset& asset) const;
    void deleteAssetWithObjects(const Asset& asset);
    void deleteDerivedFiles(const Asset& asset, bool withStoredBytes) const;
    void removeEmptyDirectory(const Index& index, const std::string& path) const;

    void event(const Asset& asset, wire::Change change, const std::string& updatedAt) {
        m_out.events.push_back(gapnames::eventOf("asset", asset.id, asset.projectId, change, updatedAt, m_userId));
    }
    void directoryEvent(const std::string& projectId, const std::string& path, wire::Change change,
                        const std::string& updatedAt = {}) {
        if (path.empty()) return;
        m_out.events.push_back(gapnames::eventOf("asset", directoryFolderId(m_userId, projectId, path),
                                                 projectId, change, updatedAt, m_userId));
    }
    void answerRow(const std::string& id) {
        m_out.payloadProcedure = "assets.get";
        m_out.payloadInput = Json{{"id", id}}.dump();
    }
    Json directoryEntry(const std::string& projectId, const std::string& path, std::int64_t modifiedMs) const;

    sqlite3* m_db;
    const fs::path& m_assetsDir;
    const std::string& m_userId;
    const Json& m_params;
    store::Scope m_scope;
    bool m_trusted = false;
    const DraftAssetReferences* m_drafts;
    GapOutcome m_out;
};

GapOutcome Write::run(std::string_view method) {
    if (method == "assets.createFolder") return createFolder();
    if (method == "assets.delete") return remove();
    if (method == "assets.relinkExternal") return relink();
    return update();
}

void Write::requireScope(const std::string& projectId, const std::string& what) const {
    if (!m_scope.covers(m_userId, projectId)) throw refuse(ErrorCode::GrantDenied, what + " is in a project outside the granted scope");
}

Asset Write::requireAsset(const std::string& id) {
    auto asset = findAsset(m_db, m_userId, id);
    if (!asset) throw refuse(ErrorCode::NotFound, "Asset not found");
    requireScope(asset->projectId, "Asset " + asset->id);
    return std::move(*asset);
}

// A string field of the input. Another type is a refusal.
std::optional<std::string> Write::optionalString(const char* key) const {
    const auto it = m_params.find(key);
    if (it == m_params.end()) return std::nullopt;
    if (!it->is_string()) throw refuse(ErrorCode::Validation, std::string(key) + " must be a string");
    return it->get<std::string>();
}

std::optional<fs::path> Write::projectRoot(const std::string& projectId) const {
    const auto folder = store::folderOf(m_db, m_userId, projectId);
    if (!folder) return std::nullopt;
    return folder->folder;
}

std::set<std::string> Write::declaredNested(const fs::path& root) const {
    std::set<std::string> out;
    for (const std::string& path : store::workspaceFolders(m_db, m_userId)) {
        std::error_code ec;
        const fs::path real = fs::canonical(wire::pathFromUtf8(path), ec);
        if (ec) continue;
        const fs::path relative = real.lexically_relative(root);
        if (relative.empty() || relative == "." || *relative.begin() == "..") continue;
        out.insert(gapnames::lower(wire::pathUtf8(relative.generic_string())));
    }
    return out;
}

Write::Index Write::loadIndex(const std::string& projectId) const {
    Index index;
    index.projectId = projectId;
    index.root = projectRoot(projectId);
    if (index.root) index.declared = declaredNested(index.folder());
    {
        Statement query(m_db, "SELECT id, name, parent_id FROM nodetool_assets WHERE user_id = ? AND content_type = 'folder'");
        query.text(m_userId);
        while (query.row()) {
            const Row row = query.all();
            index.folders.emplace(savesql::textOf(row, "id"), LegacyFolder{savesql::textOf(row, "name"), savesql::optionalText(row, "parent_id")});
        }
        store::requireOk(m_db, query, "the read of the folder rows");
    }
    for (Asset& asset : selectAssets(m_db, "SELECT * FROM nodetool_assets WHERE user_id = ? AND project_id = ?", {m_userId, projectId})) {
        if (asset.isFolder()) {
            std::set<std::string> seen;
            std::string path = pathOfFolder(index, asset.id, seen);
            index.folderRows.emplace_back(std::move(asset), std::move(path));
        } else {
            index.assets.push_back(std::move(asset));
        }
    }
    return index;
}

// ProjectDirectoryResolver.pathOfFolder. A parent cycle ends at the root.
std::string Write::pathOfFolder(const Index& index, const std::string& id, std::set<std::string>& seen) const {
    const auto it = index.folders.find(id);
    if (it == index.folders.end()) return {};
    if (!seen.insert(id).second) return {};
    const LegacyFolder& folder = it->second;
    std::string parent;
    if (folder.parentId && !folder.parentId->empty()) {
        if (const auto ref = parseDirectoryId(*folder.parentId)) parent = ref->projectId == index.projectId ? ref->path : std::string();
        else parent = pathOfFolder(index, *folder.parentId, seen);
    }
    return joinDirectory(parent, folderNameAsDirectory(folder.name));
}

// ProjectDirectoryResolver.directoryOfParent.
std::string Write::directoryOfParent(const Index& index, const std::optional<std::string>& parentId) const {
    if (!parentId || parentId->empty()) return {};
    if (const auto ref = parseDirectoryId(*parentId)) return ref->projectId == index.projectId ? ref->path : std::string();
    std::set<std::string> seen;
    return pathOfFolder(index, *parentId, seen);
}

// ProjectDirectoryResolver.directoryOf: the directory of the file, else the one the parent names.
std::string Write::directoryOf(const Index& index, const Asset& asset) const {
    if (asset.hasProjectFile()) return parentDirectory(asset.file());
    return directoryOfParent(index, asset.parentId);
}

// The directories the rows name, with every ancestor (withAncestorDirectories).
std::set<std::string> Write::rowDirectories(const Index& index) const {
    std::set<std::string> all;
    const auto add = [&all](std::string path) {
        for (; !path.empty() && !all.contains(path); path = parentDirectory(path)) all.insert(path);
    };
    for (const auto& [row, path] : index.folderRows) add(path);
    for (const Asset& asset : index.assets) add(directoryOf(index, asset));
    return all;
}

bool Write::directoryExists(const Index& index, const std::string& path) const {
    if (rowDirectories(index).contains(path)) return true;
    if (!index.root) return false;
    const auto under = gapnames::pathUnder(index.folder(), path);
    std::error_code ec;
    return under && fs::exists(fs::symlink_status(*under, ec));
}

bool Write::isNested(const Index& index, const std::string& key) {
    if (key.empty() || !index.root || !workspaceKey(key)) return false;
    if (index.declared.contains(gapnames::lower(key))) return true;
    const auto under = gapnames::pathUnder(index.folder(), key);
    std::error_code ec;
    return under && fs::is_directory(fs::symlink_status(*under, ec)) && fs::exists(fs::symlink_status(*under / ".nodetool", ec));
}

bool Write::holds(const Index& index, const std::string& key) {
    for (std::size_t slash = key.find('/'); slash != std::string::npos && slash > 0; slash = key.find('/', slash + 1)) {
        if (isNested(index, key.substr(0, slash))) return true;
    }
    return false;
}

bool Write::covers(const Index& index, const std::string& key) { return holds(index, key) || isNested(index, key); }

// Whether the directory `key` holds a .nodetool directory or a nested folder below it.
bool Write::holdsReserved(const Index& index, const std::string& key) {
    const auto start = gapnames::pathUnder(index.folder(), key);
    if (!start) return false;
    std::error_code ec;
    for (auto it = fs::recursive_directory_iterator(*start, ec); !ec && it != fs::recursive_directory_iterator(); it.increment(ec)) {
        if (!it->is_directory(ec) || it->is_symlink(ec)) continue;
        if (gapnames::lower(wire::pathUtf8(it->path().filename())) == ".nodetool") return true;
        const std::string sub = wire::pathUtf8(it->path().lexically_relative(index.folder()).generic_string());
        if (isNested(index, sub)) return true;
    }
    return false;
}

// directoryOfNewParent of the router. Nullopt: the parent is no directory, so the folder-row rules apply.
std::optional<std::string> Write::directoryOfNewParent(const std::string& projectId, const std::string& parentId) const {
    if (parentId == m_userId) return std::string();
    if (const auto ref = parseDirectoryId(parentId)) {
        if (ref->projectId != projectId) throw refuse(ErrorCode::Validation, "That folder belongs to another project");
        return ref->path;
    }
    const auto folder = findAsset(m_db, m_userId, parentId);
    if (!folder || !folder->isFolder()) return std::nullopt;
    Index index;
    index.projectId = projectId;
    Statement query(m_db, "SELECT id, name, parent_id FROM nodetool_assets WHERE user_id = ? AND content_type = 'folder'");
    query.text(m_userId);
    while (query.row()) {
        const Row row = query.all();
        index.folders.emplace(savesql::textOf(row, "id"), LegacyFolder{savesql::textOf(row, "name"), savesql::optionalText(row, "parent_id")});
    }
    store::requireOk(m_db, query, "the read of the folder rows");
    std::set<std::string> seen;
    return pathOfFolder(index, folder->id, seen);
}

// resolveValidParent of the router with Asset.validateParent: the full id of a valid parent.
std::string Write::resolveValidParent(const Asset& asset, const std::string& parentId) const {
    if (parentId == m_userId) return m_userId;
    const auto invalid = [](const char* why) { return refuse(ErrorCode::Validation, why); };
    if (parentId == asset.id) throw invalid("An asset cannot be its own parent");
    const auto parent = findAsset(m_db, m_userId, parentId);
    if (!parent) throw invalid("Parent folder not found");
    if (parent->id == asset.id) throw invalid("An asset cannot be its own parent");
    if (!parent->isFolder()) throw invalid("Parent must be a folder");
    // Walk up from the new parent: reaching the asset means a move under its own descendant.
    std::set<std::string> seen{parentId};
    std::optional<std::string> current = parent->parentId;
    while (current && !current->empty() && *current != m_userId) {
        if (*current == asset.id) throw invalid("Cannot move an asset into one of its own descendants");
        if (!seen.insert(*current).second) break;
        const auto ancestor = findAsset(m_db, m_userId, *current);
        if (!ancestor) break;
        current = ancestor->parentId;
    }
    return parent->id;
}

// directoryFolderResponse of asset-response.ts.
Json Write::directoryEntry(const std::string& projectId, const std::string& path, std::int64_t modifiedMs) const {
    const std::string at = gapnames::isoOf(modifiedMs);
    return {{"id", directoryFolderId(m_userId, projectId, path)},
            {"user_id", m_userId},
            {"workflow_id", nullptr},
            {"parent_id", directoryFolderId(m_userId, projectId, parentDirectory(path))},
            {"name", directoryName(path)},
            {"content_type", "folder"},
            {"size", nullptr},
            {"metadata", nullptr},
            {"sketch_document_id", nullptr},
            {"created_at", at},
            {"updated_at", at},
            {"get_url", nullptr},
            {"thumb_url", nullptr},
            {"duration", nullptr},
            {"node_id", nullptr},
            {"job_id", nullptr},
            {"timeline_id", nullptr},
            {"project_id", projectId}};
}

// ---- files -----------------------------------------------------------------

// A new file at `target` with the bytes of `source`. False: the name is taken.
bool copyNew(const fs::path& source, const fs::path& target) {
    std::error_code ec;
    fs::create_directories(target.parent_path(), ec);
    const gapfiles::Created made = gapfiles::createExclusive(target);
    if (made == gapfiles::Created::Exists) return false;
    if (made != gapfiles::Created::Done) throw refuse(ErrorCode::Internal, "cannot create " + wire::pathUtf8(target) + ": " + gapfiles::lastError());
    if (!gapfiles::copyBytes(source, target)) {
        const std::string why = gapfiles::lastError();
        gapfiles::removeFile(target);
        throw refuse(ErrorCode::Internal, "cannot copy into " + wire::pathUtf8(target) + ": " + why);
    }
    return true;
}

// claimFile of project-asset.ts: `stem.ext`, else `stem-2.ext` and on, never
// replacing a file. Names compare without case, and a name a row records is
// skipped although its file is gone. Returns the project-relative path.
std::string Write::claimFile(const Index& index, const std::string& projectId, const std::string& directory, const std::string& stem,
                             const std::string& extension, const fs::path& source) const {
    const fs::path& root = index.folder();
    if (!directory.empty() && covers(index, directory)) {
        throw refuse(ErrorCode::Validation, "Path '" + directory + "' is in the folder of another project inside this one. Its files belong to that "
                                            "project. Open that project to use them.");
    }
    std::set<std::string> taken;
    std::error_code ec;
    const auto dir = directory.empty() ? std::optional<fs::path>(root) : gapnames::pathUnder(root, directory);
    if (dir) {
        for (const auto& item : fs::directory_iterator(*dir, ec)) taken.insert(gapnames::lower(wire::pathUtf8(item.path().filename())));
    }
    const std::string suffix = extension.empty() ? std::string() : "." + extension;
    for (int n = 1; n <= kMaxFileSuffix; ++n) {
        const std::string fileName = (n == 1 ? stem : stem + "-" + std::to_string(n)) + suffix;
        if (taken.contains(gapnames::lower(fileName))) continue;
        const auto key = workspaceKey(joinDirectory(directory, fileName));
        if (!key) throw keyRefusal(joinDirectory(directory, fileName));
        taken.insert(gapnames::lower(fileName));
        Statement rows(m_db, "SELECT 1 FROM nodetool_assets WHERE user_id = ? AND project_id = ? AND workspace_path = ?");
        if (rows.text(m_userId).text(projectId).text(*key).row()) continue;
        const auto target = gapnames::pathUnder(root, *key);
        if (target && copyNew(source, *target)) return *key;
    }
    throw refuse(ErrorCode::Internal, "No free file name for \"" + stem + suffix + "\" in " + (directory.empty() ? "the project folder" : directory));
}

// relocateProjectAssetFile: copy the file of `asset` to a free name built
// from `to` and point the asset at the copy. The old file leaves when the row
// is saved. Nullopt: the asset keeps no file of its own in its folder.
std::optional<std::string> Write::relocate(const Index& index, Asset& asset, const SplitPath& to, Ordered& metadata, FileChanges& changes) const {
    const fs::path& root = index.folder();
    const std::string from = asset.file();
    const auto source = gapnames::pathUnder(root, from);
    const auto facts = source ? gapfiles::factsOf(*source) : std::nullopt;
    if (!facts || !facts->regular) throw refuse(ErrorCode::Internal, "The file " + from + " is not in the project folder");
    const std::string copy = claimFile(index, asset.projectId, to.directory, to.stem, to.extension, *source);
    const fs::path copied = underRoot(root, copy);
    changes.add(*source, copied);
    asset.workspacePath = copy;
    if (metadata.is_object() && metadata.contains("workspace_mtime")) {
        if (const auto info = gapfiles::factsOf(copied)) metadata["workspace_mtime"] = info->mtimeMs;
    }
    return copy;
}

// createProjectDirectory of project-asset-directories.ts.
std::string Write::createProjectDirectory(const Index& index, const std::string& parent, const std::string& name) const {
    if (!index.root) throw refuse(ErrorCode::Unavailable, std::string(kFolderUnreachable));
    const std::string segment = folderNameAsDirectory(name);
    if (isHiddenDirectory(segment)) throw refuse(ErrorCode::Validation, hiddenNameMessage(segment));
    const auto key = workspaceKey(joinDirectory(parent, segment));
    if (!key) throw refuse(ErrorCode::Validation, "\"" + name + "\" cannot be a folder name here");
    if (covers(index, *key)) throw refuse(ErrorCode::Validation, "\"" + *key + "\" is in the folder of another project");
    // A name in use is refused, not suffixed: the user named the folder.
    if (directoryExists(index, *key)) throw refuse(ErrorCode::Validation, "A folder or file named \"" + directoryName(*key) + "\" already exists here");
    std::error_code ec;
    fs::create_directories(underRoot(index.folder(), *key), ec);
    if (ec) throw refuse(ErrorCode::Internal, "cannot create the folder " + *key + ": " + ec.message());
    return *key;
}

// moveProjectDirectory of project-asset-directories.ts: the directory moves
// in one step on disk, then the rows under it are rewritten.
std::string Write::moveProjectDirectory(const std::string& projectId, const std::string& from, const std::string& to) {
    const Index index = loadIndex(projectId);
    if (!index.root) throw refuse(ErrorCode::Unavailable, std::string(kFolderUnreachable));
    const auto target = workspaceKey(to);
    if (!target) throw refuse(ErrorCode::Validation, "\"" + to + "\" cannot be a folder here");
    if (from.empty()) throw refuse(ErrorCode::Validation, "The project folder cannot move");
    if (*target == from) return from;
    if (isWithinDirectory(*target, from)) throw refuse(ErrorCode::Validation, "A folder cannot move into itself");
    if (isHiddenDirectory(directoryName(*target))) throw refuse(ErrorCode::Validation, hiddenNameMessage(directoryName(*target)));
    for (const std::string& path : {from, *target}) {
        if (covers(index, path)) throw refuse(ErrorCode::Validation, "\"" + path + "\" is in the folder of another project");
    }
    if (!sameLower(*target, from) && directoryExists(index, *target)) {
        throw refuse(ErrorCode::Validation, "A folder or file named \"" + directoryName(*target) + "\" already exists there");
    }
    const fs::path source = underRoot(index.folder(), from);
    const fs::path destination = underRoot(index.folder(), *target);
    std::error_code ec;
    const bool onDisk = fs::is_directory(fs::symlink_status(source, ec));
    if (onDisk) {
        if (holdsReserved(index, from)) {
            throw refuse(ErrorCode::Validation, "\"" + directoryName(from) + "\" holds the folder of another project and cannot be renamed or moved");
        }
        fs::create_directories(destination.parent_path(), ec);
        fs::rename(source, destination, ec);
        if (ec) throw refuse(ErrorCode::Internal, "cannot move the folder " + from + ": " + ec.message());
    }
    // Asset.moveWorkspaceDirectory: every row with a file under `from`, in one statement.
    // FS-16: compute prefix character length in SQL with length(?) rather than UTF-8 byte
    // count prefix.size(), because SQLite substr() counts Unicode characters.
    const std::string prefix = from + "/";
    const std::string now = store::nowIso();
    std::vector<Asset> moved;
    try {
        moved = selectAssets(m_db, "SELECT * FROM nodetool_assets WHERE user_id = ? AND project_id = ? AND substr(workspace_path, 1, length(?)) = ?",
                             {m_userId, projectId, prefix, prefix});
        execute(m_db, "UPDATE nodetool_assets SET workspace_path = ? || substr(workspace_path, length(?) + 1), updated_at = ? "
                      "WHERE user_id = ? AND project_id = ? AND substr(workspace_path, 1, length(?)) = ?",
                {*target + "/", prefix, now, m_userId, projectId, prefix, prefix}, "the rows of the moved folder");
    } catch (...) {
        // The rows could not be rewritten: the directory moves back.
        if (onDisk) {
            std::error_code back;
            fs::rename(destination, source, back);
        }
        throw;
    }
    for (const Asset& asset : moved) event(asset, wire::Change::Updated, now);
    // refileLegacyRows: the rows with no file in the folder keep their place under `to`.
    for (const auto& [row, path] : index.folderRows) {
        if (!isWithinDirectory(path, from)) continue;
        const std::string next = remap(path, from, *target);
        execute(m_db, "UPDATE nodetool_assets SET parent_id = ?, name = ?, updated_at = ? WHERE id = ? AND user_id = ?",
                {directoryFolderId(m_userId, projectId, parentDirectory(next)), directoryName(next), now, row.id, m_userId}, "a folder row");
        event(row, wire::Change::Updated, now);
    }
    for (const Asset& row : index.assets) {
        if (row.hasProjectFile()) continue;
        const std::string dir = directoryOfParent(index, row.parentId);
        if (!isWithinDirectory(dir, from)) continue;
        execute(m_db, "UPDATE nodetool_assets SET parent_id = ?, updated_at = ? WHERE id = ? AND user_id = ?",
                {directoryFolderId(m_userId, projectId, remap(dir, from, *target)), now, row.id, m_userId}, "an asset row");
        event(row, wire::Change::Updated, now);
    }
    return *target;
}

// The derived files of an asset under <data folder>/assets: the thumbnail and
// the video proxy, and with `withStoredBytes` the stored file of an old
// server asset. Both key shapes, best effort (deleteAssetObjects).
void Write::deleteDerivedFiles(const Asset& asset, bool withStoredBytes) const {
    std::vector<std::string> names{asset.id + "_thumb.jpg", asset.id + "_proxy.mp4", asset.id + "_proxy.webm", asset.id + "_proxy.json"};
    std::vector<fs::path> files;
    const auto plain = [](const std::string& part) { return !part.empty() && part.find_first_of("/\\") == std::string::npos && part != "." && part != ".."; };
    for (const std::string& name : names) {
        if (!plain(name)) continue;
        if (plain(asset.userId)) files.push_back(m_assetsDir / wire::pathFromUtf8(asset.userId) / wire::pathFromUtf8(name));
        files.push_back(m_assetsDir / wire::pathFromUtf8(name));
    }
    if (withStoredBytes) {
        for (fs::path& file : gapnames::legacyFiles(m_assetsDir, asset.userId, asset.id, asset.contentType)) files.push_back(std::move(file));
    }
    for (const fs::path& file : files) {
        if (gapnames::fileInside(m_assetsDir, file)) gapfiles::removeFile(file);
    }
}

// deleteAssetWithObjects of the router: the file in the project folder first,
// then the derived files, then the row.
void Write::deleteAssetWithObjects(const Asset& asset) {
    if (asset.hasProjectFile()) {
        const Index index = std::invoke([&] {
            Index out;
            out.projectId = asset.projectId;
            out.root = projectRoot(asset.projectId);
            if (out.root) out.declared = declaredNested(*out.root);
            return out;
        });
        if (!index.root) throw refuse(ErrorCode::Unavailable, std::string(kFolderUnreachable));
        // A file in the folder of another project is that project's: the row keeps no file of its own.
        // FS-12: walk parent components via pinned no-follow directory handles and unlink
        // relative to the verified parent so symlinked parents never redirect deletion outside the project.
        if (!holds(index, asset.file())) {
            if (gapnames::pathUnder(index.folder(), asset.file())) {
                if (const auto rootDir = gapfiles::PinnedDir::openNoFollow(index.folder())) {
                    (void)rootDir->unlinkRelativeNoFollow(wire::pathFromUtf8(asset.file()));
                }
            }
        }
    }
    if (!asset.isFolder()) deleteDerivedFiles(asset, !asset.isExternal());
    // The versions of a Markdown document go with it, as the foreign key's cascade takes them.
    if (tableExists(m_db, "text_document_versions")) execute(m_db, "DELETE FROM text_document_versions WHERE asset_id = ?", {asset.id}, "the versions");
    execute(m_db, "DELETE FROM nodetool_assets WHERE id = ? AND user_id = ?", {asset.id, m_userId}, "the delete of the asset");
    event(asset, wire::Change::Deleted, {});
}

// Collect child rows before removing any files. `visited` breaks parent cycles.
void Write::collectFolderTree(const Asset& folder, std::set<std::string>& visited, std::vector<Asset>& tree) {
    if (!visited.insert(folder.id).second) return;
    const auto children = selectAssets(m_db, "SELECT * FROM nodetool_assets WHERE user_id = ? AND parent_id = ? ORDER BY created_at DESC, id DESC",
                                       {m_userId, folder.id});
    for (const auto& child : children) {
        if (child.isFolder()) collectFolderTree(child, visited, tree);
        else tree.push_back(child);
    }
    tree.push_back(folder);
}

void Write::requireDeletable(const Asset& asset) const {
    requireScope(asset.projectId, "Asset " + asset.id);
    refuseSystem(asset);
    if (asset.hasProjectFile() && !projectRoot(asset.projectId)) {
        throw refuse(ErrorCode::Unavailable, std::string(kFolderUnreachable));
    }
}

// removeEmptyProjectDirectory: the directory leaves when no file is left in
// it. The .nodetool directory and the folder of another project below it are
// not its own, so their files do not count and they stay.
void Write::removeEmptyDirectory(const Index& index, const std::string& path) const {
    if (path.empty() || !index.root || covers(index, path)) return;
    const auto start = gapnames::pathUnder(index.folder(), path);
    std::error_code ec;
    if (!start || !fs::is_directory(fs::symlink_status(*start, ec))) return;
    std::vector<fs::path> directories{*start};
    for (auto it = fs::recursive_directory_iterator(*start, ec); !ec && it != fs::recursive_directory_iterator(); it.increment(ec)) {
        const auto status = it->symlink_status(ec);
        if (!fs::is_directory(status)) return;  // a file the browser does not index keeps the directory
        const std::string name = gapnames::lower(wire::pathUtf8(it->path().filename()));
        const std::string key = wire::pathUtf8(it->path().lexically_relative(index.folder()).generic_string());
        if (name == ".nodetool" || isNested(index, key)) {
            it.disable_recursion_pending();
            continue;
        }
        directories.push_back(it->path());
    }
    if (ec) return;
    // Deepest first. A directory that still holds a kept one is not empty and stays.
    std::sort(directories.begin(), directories.end(), [](const fs::path& a, const fs::path& b) {
        return std::distance(a.begin(), a.end()) > std::distance(b.begin(), b.end());
    });
    for (const fs::path& dir : directories) {
        std::error_code ignored;
        (void)fs::remove(dir, ignored);
    }
}

// deleteProjectDirectory of the router: every asset under the directory with
// its file, the folder rows that spell it, and the directory when nothing is
// left in it.
std::vector<std::string> Write::deleteProjectDirectory(const DirectoryRef& ref) {
    const Index index = loadIndex(ref.projectId);
    std::vector<const Asset*> tree;
    for (const Asset& asset : index.assets) {
        if (isWithinDirectory(directoryOf(index, asset), ref.path)) tree.push_back(&asset);
    }
    AssetReferenceCheck::Ids ids;
    for (const Asset* asset : tree) {
        refuseSystem(*asset);
        if (asset->hasProjectFile() && !index.root) throw refuse(ErrorCode::Unavailable, std::string(kFolderUnreachable));
        ids.insert(asset->id);
    }
    for (const auto& [row, path] : index.folderRows) {
        if (isWithinDirectory(path, ref.path)) {
            refuseSystem(row);
            ids.insert(row.id);
        }
    }
    requireAssetsUnreferenced(m_db, m_userId, ids, m_drafts);

    std::vector<std::string> deleted;
    for (const Asset* asset : tree) {
        deleteAssetWithObjects(*asset);
        deleted.push_back(asset->id);
    }
    for (const auto& [row, path] : index.folderRows) {
        if (!isWithinDirectory(path, ref.path)) continue;
        execute(m_db, "DELETE FROM nodetool_assets WHERE id = ? AND user_id = ?", {row.id, m_userId}, "the delete of a folder row");
        event(row, wire::Change::Deleted, {});
        deleted.push_back(row.id);
    }
    removeEmptyDirectory(index, ref.path);
    const auto path = index.root ? gapnames::pathUnder(index.folder(), ref.path) : std::nullopt;
    std::error_code ec;
    if (!path || !fs::exists(fs::symlink_status(*path, ec))) {
        directoryEvent(ref.projectId, ref.path, wire::Change::Deleted);
    }
    return deleted;
}

// ---- the methods -----------------------------------------------------------

// POST /api/assets with content_type "folder": a directory inside a project, a folder row outside one.
GapOutcome Write::createFolder() {
    const auto name = optionalString("name");
    const auto parentId = optionalString("parentId");
    if (!name || !parentId) throw refuse(ErrorCode::Validation, "assets.createFolder needs a name and a parentId");
    std::string projectId = optionalString("projectId").value_or(std::string());
    if (projectId.empty()) projectId = "default";
    if (projectId != "default" && !ownsProject(m_db, m_userId, projectId)) throw refuse(ErrorCode::Validation, "Project not found");
    requireScope(projectId, "Project " + projectId);
    if (listsByDirectory(projectId)) {
        const Index index = loadIndex(projectId);
        const std::string path = createProjectDirectory(index, directoryOfParent(index, parentId), *name);
        const auto now = transport::nowMs();
        m_out.result = directoryEntry(projectId, path, now);
        directoryEvent(projectId, path, wire::Change::Created, gapnames::isoOf(now));
        return std::move(m_out);
    }
    const std::string id = transport::randomHex32();
    const std::string now = store::nowIso();
    execute(m_db,
            "INSERT INTO nodetool_assets (id, user_id, project_id, parent_id, name, content_type, metadata, size, duration, favorite, created_at, "
            "updated_at) VALUES (?, ?, ?, ?, ?, 'folder', NULL, NULL, NULL, 0, ?, ?)",
            {id, m_userId, projectId, *parentId, *name, now, now}, "the folder row");
    Asset folder;
    folder.id = id;
    folder.projectId = projectId;
    event(folder, wire::Change::Created, now);
    answerRow(id);
    return std::move(m_out);
}

// assets.update of the router with name, parent_id, favorite and metadata.
GapOutcome Write::update() {
    const auto id = optionalString("id");
    if (!id || id->empty()) throw refuse(ErrorCode::Validation, "assets.updateMetadata needs an id");
    const auto name = optionalString("name");
    const auto parentId = optionalString("parentId");
    std::optional<bool> favorite;
    if (const auto it = m_params.find("favorite"); it != m_params.end()) {
        if (!it->is_boolean()) throw refuse(ErrorCode::Validation, "favorite must be true or false");
        favorite = it->get<bool>();
    }
    const auto sentMetadata = m_params.find("metadata");
    const bool withMetadata = sentMetadata != m_params.end();
    if (withMetadata && (!sentMetadata->is_object() || !m_params.contains("expectedMetadata"))) {
        throw refuse(ErrorCode::Validation, "assets.updateMetadata needs expectedMetadata with a metadata object");
    }
    if (const auto ref = parseDirectoryId(*id)) return updateDirectory(*ref);
    if (!name && !parentId && !favorite && !withMetadata) {
        throw refuse(ErrorCode::Validation, "assets.updateMetadata needs a name, a parentId, a favorite or a metadata object");
    }

    savesql::Transaction transaction(m_db);
    if (!transaction.open()) throw refuse(ErrorCode::Busy, "the database is busy");
    Asset asset = requireAsset(*id);
    refuseSystem(asset);
    if (const auto expected = optionalString("expectedUpdatedAt"); expected && *expected != asset.updatedAt) {
        throw refuse(ErrorCode::Conflict, "Asset changed. Reload it and try again.");
    }
    const Ordered current = metadataOf(asset.metadata);
    Ordered metadata = current;
    if (withMetadata) {
        // isDeepStrictEqual of the server: the same keys and values, in any key order.
        if (Json::parse(current.dump()) != m_params["expectedMetadata"]) {
            throw refuse(ErrorCode::Conflict, "Asset metadata changed. Reload it and try again.");
        }
        const Ordered sent = Ordered::parse(sentMetadata->dump(), nullptr, false);
        Ordered ordered = Ordered::object();
        if (current.is_object()) {
            for (const auto& [key, value] : current.items()) if (sent.contains(key)) ordered[key] = sent[key];
        }
        for (const auto& [key, value] : sent.items()) if (!ordered.contains(key)) ordered[key] = value;
        if (asset.isExternal()) {
            for (const char* key : {"external_size", "external_mtime", "collect_path"}) {
                ordered.erase(key);
                if (current.is_object() && current.contains(key)) ordered[key] = current[key];
            }
            metadata = std::move(ordered);
        } else {
            metadata = gapnames::keepOwned(ordered, current, asset.hasProjectFile());
        }
    }

    // applyUpdateFields: inside a project a move names a directory. An asset
    // with a file there moves its file, any other asset is filed under it.
    std::optional<std::string> targetDirectory;
    if (name) asset.name = *name;
    if (parentId) {
        if (listsByDirectory(asset.projectId)) targetDirectory = directoryOfNewParent(asset.projectId, *parentId);
        if (!targetDirectory) asset.parentId = resolveValidParent(asset, *parentId);
        else if (!asset.hasProjectFile()) asset.parentId = directoryFolderId(m_userId, asset.projectId, *targetDirectory);
        // The file's directory places the asset. A folder row stays its parent.
        else asset.parentId = parseDirectoryId(*parentId) ? m_userId : resolveValidParent(asset, *parentId);
    }
    if (favorite) asset.favorite = *favorite;

    // updateFolderAsset: the file moves first, then takes the new name. Each
    // copy is undone when the row is not saved.
    FileChanges changes;
    if (asset.hasProjectFile() && (targetDirectory || name)) {
        Index index;
        index.projectId = asset.projectId;
        index.root = projectRoot(asset.projectId);
        if (!index.root) throw refuse(ErrorCode::Unavailable, std::string(kFolderUnreachable));
        index.declared = declaredNested(index.folder());
        // A file in the folder of another project is not the asset's own: it stays where it is.
        const bool ownFile = !holds(index, asset.file());
        if (ownFile && targetDirectory) {
            const auto target = targetDirectory->empty() ? std::optional<std::string>(std::string()) : workspaceKey(*targetDirectory);
            if (!target) throw keyRefusal(*targetDirectory);
            const SplitPath at = splitPath(asset.file());
            if (*target != at.directory) (void)relocate(index, asset, {*target, at.stem, at.extension}, metadata, changes);
        }
        if (ownFile && name) {
            // The stem as it is made on creation, freed of the extension the file already has.
            const SplitPath at = splitPath(asset.file());
            std::string nextStem = gapnames::fileStem(*name, asset.contentType);
            const std::string dotted = "." + gapnames::lower(at.extension);
            if (!at.extension.empty() && gapnames::lower(nextStem).ends_with(dotted) && nextStem.size() > dotted.size()) {
                nextStem.resize(nextStem.size() - dotted.size());
            }
            if (nextStem != at.stem) (void)relocate(index, asset, {at.directory, nextStem, at.extension}, metadata, changes);
        }
    }

    const std::string updatedAt = store::nextIsoAfter(asset.updatedAt);
    const std::optional<std::string> storedMetadata = metadata.is_null() ? std::nullopt : std::optional<std::string>(metadata.dump());
    execute(m_db,
            "UPDATE nodetool_assets SET name = ?, parent_id = ?, favorite = ?, metadata = ?, workspace_path = ?, updated_at = ? "
            "WHERE id = ? AND user_id = ?",
            {asset.name, asset.parentId ? savesql::Cell(*asset.parentId) : savesql::Cell(nullptr), std::int64_t{asset.favorite ? 1 : 0},
             storedMetadata ? savesql::Cell(*storedMetadata) : savesql::Cell(nullptr),
             asset.workspacePath ? savesql::Cell(asset.file()) : savesql::Cell(nullptr), updatedAt, asset.id, m_userId},
            "the asset row");
    if (!transaction.commit()) throw refuse(ErrorCode::Internal, "the asset row was not written");
    changes.commit();
    event(asset, wire::Change::Updated, updatedAt);
    answerRow(asset.id);
    return std::move(m_out);
}

// updateProjectDirectory of the router: a new name renames the directory in
// place, a new parent moves it, with every asset under it.
GapOutcome Write::updateDirectory(const DirectoryRef& ref) {
    if (!ownsProject(m_db, m_userId, ref.projectId)) throw refuse(ErrorCode::NotFound, "Folder not found");
    requireScope(ref.projectId, "Folder");
    const auto name = optionalString("name");
    const auto parentId = optionalString("parentId");
    const std::optional<std::string> parent = parentId ? directoryOfNewParent(ref.projectId, *parentId) : std::optional(parentDirectory(ref.path));
    if (!parent) throw refuse(ErrorCode::Validation, "Parent folder not found");
    const std::string target = joinDirectory(*parent, name ? folderNameAsDirectory(*name) : directoryName(ref.path));
    const std::string to = target == ref.path ? ref.path : moveProjectDirectory(ref.projectId, ref.path, target);
    const auto now = transport::nowMs();
    if (to != ref.path) {
        directoryEvent(ref.projectId, ref.path, wire::Change::Deleted);
        directoryEvent(ref.projectId, to, wire::Change::Created, gapnames::isoOf(now));
    }
    m_out.result = directoryEntry(ref.projectId, to, now);
    return std::move(m_out);
}

GapOutcome Write::remove() {
    const auto id = optionalString("id");
    if (!id || id->empty()) throw refuse(ErrorCode::Validation, "assets.delete needs an id");
    std::vector<std::string> deleted;
    if (const auto ref = parseDirectoryId(*id)) {
        if (!ownsProject(m_db, m_userId, ref->projectId)) throw refuse(ErrorCode::NotFound, "Folder not found");
        requireScope(ref->projectId, "Folder");
        deleted = deleteProjectDirectory(*ref);
        deleted.push_back(*id);
    } else {
        const Asset asset = requireAsset(*id);
        refuseSystem(asset);
        if (asset.isFolder() && listsByDirectory(asset.projectId)) {
            // Inside a project a folder row stands for the directory its chain spells.
            Index index;
            index.projectId = asset.projectId;
            Statement query(m_db, "SELECT id, name, parent_id FROM nodetool_assets WHERE user_id = ? AND content_type = 'folder'");
            query.text(m_userId);
            while (query.row()) {
                const Row row = query.all();
                index.folders.emplace(savesql::textOf(row, "id"), LegacyFolder{savesql::textOf(row, "name"), savesql::optionalText(row, "parent_id")});
            }
            store::requireOk(m_db, query, "the read of the folder rows");
            std::set<std::string> seen;
            deleted = deleteProjectDirectory({asset.projectId, pathOfFolder(index, asset.id, seen)});
        } else if (asset.isFolder()) {
            std::set<std::string> visited;
            std::vector<Asset> tree;
            collectFolderTree(asset, visited, tree);
            AssetReferenceCheck::Ids ids;
            for (const auto& member : tree) {
                requireDeletable(member);
                ids.insert(member.id);
            }
            requireAssetsUnreferenced(m_db, m_userId, ids, m_drafts);
            for (const auto& member : tree) {
                if (member.isFolder()) {
                    execute(m_db, "DELETE FROM nodetool_assets WHERE id = ? AND user_id = ?", {member.id, m_userId},
                            "the delete of the folder");
                    event(member, wire::Change::Deleted, {});
                } else {
                    deleteAssetWithObjects(member);
                }
                deleted.push_back(member.id);
            }
        } else {
            requireAssetsUnreferenced(m_db, m_userId, {asset.id}, m_drafts);
            deleteAssetWithObjects(asset);
            deleted.push_back(asset.id);
        }
    }
    m_out.result = {{"deleted_asset_ids", deleted}};
    return std::move(m_out);
}

// resolveExternalFile of the router: an absolute path to a regular file, its links resolved.
struct ExternalFile {
    fs::path path;
    gapfiles::FileFacts facts;
};

ExternalFile resolveExternalFile(const std::string& path) {
    const fs::path given = wire::pathFromUtf8(path);
    if (!given.is_absolute()) throw refuse(ErrorCode::Validation, "Path must be absolute");
    std::error_code ec;
    const fs::path real = fs::canonical(given, ec);
    const auto facts = ec ? std::nullopt : gapfiles::factsOf(real);
    if (!facts) throw refuse(ErrorCode::NotFound, "File not found");
    if (!facts->regular) throw refuse(ErrorCode::Validation, "Path is not a file");
    return {real, *facts};
}

// assertSameMediaKind of the router. A name with no known type is accepted.
void requireSameMediaKind(const Asset& asset, const std::string& fileName) {
    const std::string offered = gapnames::normalizeContentType("", fileName);
    const auto kind = [](const std::string& type) { return type.substr(0, type.find('/')); };
    if (offered != "application/octet-stream" && kind(offered) != kind(asset.contentType)) {
        throw refuse(ErrorCode::Validation, "The new file is " + offered + ", but this asset is " + asset.contentType);
    }
}

std::string baseName(const std::string& path) {
    std::string unified = path;
    std::replace(unified.begin(), unified.end(), '\\', '/');
    return directoryName(unified);
}

// relinkExternal of the router: an asset with a file in its project folder
// takes another file of the folder, or a copy of a file outside it. An
// external asset takes the new path. The id stays.
GapOutcome Write::relink() {
    if (!m_trusted) throw refuse(ErrorCode::GrantDenied, "assets.relinkExternal requires a trusted session");
    const auto id = optionalString("id");
    const auto path = optionalString("path");
    if (!id || id->empty() || !path) throw refuse(ErrorCode::Validation, "assets.relinkExternal needs an id and a path");
    Asset asset = requireAsset(*id);
    refuseSystem(asset);
    Ordered metadata = metadataOf(asset.metadata);
    std::int64_t size = 0;
    const std::string updatedAt = store::nowIso();
    FileChanges copies;
    if (asset.hasProjectFile()) {
        // projectRelinkSource: a relative path is a file of the folder. An
        // absolute path is a file on this host, used in place when it lies in the folder.
        std::optional<std::string> inFolder;
        std::optional<ExternalFile> outside;
        if (!wire::pathFromUtf8(*path).is_absolute()) {
            inFolder = *path;
        } else {
            ExternalFile file = resolveExternalFile(*path);
            const auto root = projectRoot(asset.projectId);
            if (!root) throw refuse(ErrorCode::Unavailable, std::string(kFolderUnreachable));
            const fs::path relative = file.path.lexically_relative(*root);
            if (!relative.empty() && relative != "." && *relative.begin() != "..") inFolder = wire::pathUtf8(relative.generic_string());
            else outside = std::move(file);
        }
        requireSameMediaKind(asset, baseName(inFolder ? *inFolder : wire::pathUtf8(outside->path)));

        // relinkProjectAsset of project-asset.ts.
        Index index;
        index.projectId = asset.projectId;
        index.root = projectRoot(asset.projectId);
        if (!index.root) throw refuse(ErrorCode::Unavailable, std::string(kFolderUnreachable));
        index.declared = declaredNested(index.folder());
        std::string to;
        fs::path hashed;
        if (inFolder) {
            const auto key = workspaceKey(*inFolder);
            if (!key) throw keyRefusal(*inFolder);
            to = *key;
            if (holds(index, to)) throw refuse(ErrorCode::Validation, "The file " + to + " is in the folder of another project");
            const auto file = gapnames::pathUnder(index.folder(), to);
            const auto facts = file ? gapfiles::factsOf(*file) : std::nullopt;
            std::error_code ec;
            if (!facts || fs::is_directory(fs::status(*file, ec))) throw refuse(ErrorCode::Validation, "No file at " + to + " in the project folder");
            Statement owners(m_db, "SELECT 1 FROM nodetool_assets WHERE user_id = ? AND project_id = ? AND workspace_path = ? AND id <> ?");
            if (owners.text(m_userId).text(asset.projectId).text(to).text(asset.id).row()) {
                throw refuse(ErrorCode::Validation, "The file " + to + " already belongs to another asset");
            }
            hashed = *file;
        } else {
            const std::string directory = holds(index, asset.file()) ? std::string(kImportedDir) : splitPath(asset.file()).directory;
            const std::string fileName = baseName(wire::pathUtf8(outside->path));
            const SplitPath named = splitPath(fileName);
            const auto sameName = workspaceKey(joinDirectory(directory, fileName));
            // The asset's own missing file leaves its name free for the copy.
            const auto ownTarget = sameName ? gapnames::pathUnder(index.folder(), *sameName) : std::nullopt;
            if (sameName && *sameName == asset.file() && ownTarget && copyNew(outside->path, *ownTarget)) {
                to = *sameName;
            } else {
                to = claimFile(index, asset.projectId, directory, named.stem, named.extension, outside->path);
            }
            const fs::path copy = underRoot(index.folder(), to);
            // Only a copy this call made is removed when the row is not saved. The old file always stays.
            copies.add({}, copy);
            hashed = outside->path;
        }
        const fs::path placed = underRoot(index.folder(), to);
        const auto facts = gapfiles::factsOf(placed);
        const auto hashes = facts ? gapnames::hashesOf(hashed, facts->size) : std::nullopt;
        if (!facts || !hashes) throw refuse(ErrorCode::Internal, "cannot read the file " + to);
        asset.workspacePath = to;
        size = static_cast<std::int64_t>(facts->size);
        metadata = gapnames::withFingerprint(metadata, *facts, hashes->partial);
        execute(m_db, "UPDATE nodetool_assets SET workspace_path = ?, size = ?, metadata = ?, content_hash = NULL, updated_at = ? WHERE id = ? AND user_id = ?",
                {to, size, metadata.dump(), updatedAt, asset.id, m_userId}, "the asset row");
    } else if (!asset.isExternal()) {
        throw refuse(ErrorCode::Validation, "Only an asset that references a file in place can be relinked");
    } else {
        const ExternalFile file = resolveExternalFile(*path);
        requireSameMediaKind(asset, baseName(wire::pathUtf8(file.path)));
        Ordered next = metadata.is_object() ? metadata : Ordered::object();
        next["external_size"] = file.facts.size;
        next["external_mtime"] = file.facts.mtimeMs;
        size = static_cast<std::int64_t>(file.facts.size);
        execute(m_db, "UPDATE nodetool_assets SET external_path = ?, size = ?, metadata = ?, updated_at = ? WHERE id = ? AND user_id = ?",
                {wire::pathUtf8(file.path), size, next.dump(), updatedAt, asset.id, m_userId}, "the asset row");
    }
    // The row names the new file: no copy is undone, and no old file is removed.
    copies.commit();
    // The thumbnail and the proxy were made from the previous file.
    deleteDerivedFiles(asset, false);
    event(asset, wire::Change::Updated, updatedAt);
    answerRow(asset.id);
    return std::move(m_out);
}

} // namespace

bool handles(std::string_view method) {
    return method == "assets.createFolder" || method == "assets.delete" || method == "assets.relinkExternal" ||
           method == "assets.updateMetadata";
}

GapOutcome run(sqlite3* db, const std::filesystem::path& assetsDir, const GapRequest& request) {
    try {
        Write write(db, assetsDir, request);
        return write.run(request.method);
    } catch (const store::Refusal& refusal) {
        GapOutcome out;
        out.error = refusal.error;
        return out;
    } catch (const std::exception& error) {
        GapOutcome out;
        out.error = wire::WireError::make(ErrorCode::Internal, error.what());
        return out;
    }
}

} // namespace nodetool::daemon::server::assetmanage
