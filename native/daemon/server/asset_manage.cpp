#include "asset_manage.h"

#include "asset_reference_store.h"

#include "gap_files.h"
#include "gap_names.h"
#include "store_common.h"

#include "nodetool/daemon/transport.h"
#include "nodetool/daemon/wire/paths.h"

#include <algorithm>
#include <array>
#include <cmath>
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
    std::optional<double> duration;
    std::optional<std::string> timelineId;
    std::optional<std::string> sketchDocumentId;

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
    if (const auto dur = savesql::cellOf(row, "duration"); const auto* d = std::get_if<double>(&dur)) {
        asset.duration = *d;
    } else if (const auto* i = std::get_if<std::int64_t>(&dur)) {
        asset.duration = static_cast<double>(*i);
    }
    asset.timelineId = savesql::optionalText(row, "timeline_id");
    asset.sketchDocumentId = savesql::optionalText(row, "sketch_document_id");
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
    if (!gapnames::isSystemEntityMetadata(metadataOf(asset.metadata))) return;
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
    Write(sqlite3* db, const fs::path& database, const fs::path& assetsDir, const GapRequest& request)
        : m_db(db), m_database(database), m_assetsDir(assetsDir), m_userId(request.userId), m_params(request.params),
          m_scope(store::Scope::of(request.params)), m_trusted(request.trusted), m_drafts(request.drafts.get()) {}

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
    GapOutcome createExternal();
    GapOutcome copyToProject();
    GapOutcome moveToProject();
    GapOutcome collectLinked();

    // Folder lock helpers (Q5): always acquired BEFORE opening SQLite transactions,
    // in deterministic sorted (userId, projectId) order.
    std::string lockProjectIdFor(const std::string& projectId) const;
    gapnames::FolderLockSet lockProjects(const std::set<std::string>& projectIds) const;

    struct CopyResult {
        std::string assetId;
        bool copied = false;
    };
    void collectCopyProjects(const std::string& assetId, std::set<std::string>& visited, std::set<std::string>& projects) const;
    std::optional<fs::path> locateSourceBytes(const Asset& source) const;
    CopyResult copyAssetRecursive(const std::string& assetId, const Index& destIndex, std::set<std::string>& visiting,
                                  FileChanges& changes, std::vector<wire::ChangeEvent>& createdEvents);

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
    const fs::path& m_database;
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
    if (method == "assets.createExternal") return createExternal();
    if (method == "assets.copyToProject") return copyToProject();
    if (method == "assets.moveToProject") return moveToProject();
    if (method == "assets.collectLinked") return collectLinked();
    return update();
}

std::string Write::lockProjectIdFor(const std::string& projectId) const {
    if (const auto folder = store::folderOf(m_db, m_userId, projectId)) return folder->projectId;
    return projectId;
}

gapnames::FolderLockSet Write::lockProjects(const std::set<std::string>& projectIds) const {
    std::set<std::pair<std::string, std::string>> targets;
    for (const std::string& projectId : projectIds) {
        if (!projectId.empty()) targets.emplace(m_userId, lockProjectIdFor(projectId));
    }
    gapnames::FolderLockSet locks;
    if (!locks.acquire(m_database, targets)) {
        throw refuse(ErrorCode::Busy, "the project folder lock was not taken");
    }
    return locks;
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
    gapnames::deleteDerivedFiles(m_assetsDir, asset.userId, asset.id, asset.contentType, withStoredBytes);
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
        const auto folderLocks = lockProjects({projectId});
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

// normalizeSearchTags of @nodetool-ai/protocol: trimmed, lowercase, no empties, deduplicated in order.
Ordered normalizeTagsArray(const Json& rawTags) {
    if (!rawTags.is_array()) throw refuse(ErrorCode::Validation, "tags must be an array of strings");
    Ordered out = Ordered::array();
    std::set<std::string> seen;
    for (const auto& entry : rawTags) {
        if (!entry.is_string()) throw refuse(ErrorCode::Validation, "tags must be an array of strings");
        const std::string normalized = gapnames::lower(trimmed(entry.get<std::string>()));
        if (!normalized.empty() && seen.insert(normalized).second) out.push_back(normalized);
    }
    return out;
}

// assets.update of the router with name, parent_id, favorite, metadata, tags,
// timelineId, sketchDocumentId, contentType, and size.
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
    const auto sentTags = m_params.find("tags");
    const bool withTags = sentTags != m_params.end();
    Ordered normalizedTags = withTags ? normalizeTagsArray(*sentTags) : Ordered();

    bool withTimelineId = false;
    std::optional<std::string> timelineId;
    if (const auto it = m_params.find("timelineId"); it != m_params.end()) {
        withTimelineId = true;
        if (it->is_null()) {
            timelineId = std::nullopt;
        } else if (it->is_string()) {
            timelineId = it->get<std::string>();
        } else {
            throw refuse(ErrorCode::Validation, "timelineId must be a string or null");
        }
    }

    bool withSketchDocumentId = false;
    std::optional<std::string> sketchDocumentId;
    if (const auto it = m_params.find("sketchDocumentId"); it != m_params.end()) {
        withSketchDocumentId = true;
        if (it->is_null()) {
            sketchDocumentId = std::nullopt;
        } else if (it->is_string()) {
            sketchDocumentId = it->get<std::string>();
        } else {
            throw refuse(ErrorCode::Validation, "sketchDocumentId must be a string or null");
        }
    }

    std::optional<std::string> contentType;
    if (const auto it = m_params.find("contentType"); it != m_params.end()) {
        if (!it->is_string() || it->get_ref<const std::string&>().empty()) {
            throw refuse(ErrorCode::Validation, "contentType must be a non-empty string");
        }
        contentType = it->get<std::string>();
    }

    bool withSize = false;
    std::optional<std::int64_t> sizeValue;
    if (const auto it = m_params.find("size"); it != m_params.end()) {
        withSize = true;
        if (it->is_null()) {
            sizeValue = std::nullopt;
        } else if (it->is_number_integer()) {
            const std::int64_t v = it->get<std::int64_t>();
            if (v < 0) throw refuse(ErrorCode::Validation, "size must be a non-negative integer or null");
            sizeValue = v;
        } else {
            throw refuse(ErrorCode::Validation, "size must be a non-negative integer or null");
        }
    }

    bool withDuration = false;
    std::optional<double> durationValue;
    if (const auto it = m_params.find("duration"); it != m_params.end()) {
        withDuration = true;
        if (it->is_null()) {
            durationValue = std::nullopt;
        } else if (it->is_number()) {
            const double v = it->get<double>();
            if (!std::isfinite(v) || v < 0.0) {
                throw refuse(ErrorCode::Validation, "duration must be a non-negative finite number or null");
            }
            durationValue = v;
        } else {
            throw refuse(ErrorCode::Validation, "duration must be a non-negative finite number or null");
        }
    }

    if (const auto ref = parseDirectoryId(*id)) return updateDirectory(*ref);
    if (!name && !parentId && !favorite && !withMetadata && !withTags &&
        !withTimelineId && !withSketchDocumentId && !contentType && !withSize && !withDuration) {
        throw refuse(ErrorCode::Validation, "assets.updateMetadata needs at least one field to update");
    }

    // Lock ordering (Q5): acquire FolderLock BEFORE opening SQLite BEGIN IMMEDIATE transaction.
    gapnames::FolderLockSet folderLocks;
    if (name || parentId) {
        if (const auto preview = findAsset(m_db, m_userId, *id); preview && preview->hasProjectFile()) {
            folderLocks = lockProjects({preview->projectId});
        }
    }

    savesql::Transaction transaction(m_db);
    if (!transaction.open()) throw refuse(ErrorCode::Busy, "the database is busy");
    Asset asset = requireAsset(*id);
    refuseSystem(asset);
    if (const auto expected = optionalString("expectedUpdatedAt"); expected && *expected != asset.updatedAt) {
        throw refuse(ErrorCode::Conflict, "Asset changed. Reload it and try again.");
    }
    if (contentType) {
        if (gapnames::fileExtension(*contentType) != gapnames::fileExtension(asset.contentType)) {
            throw refuse(ErrorCode::Validation,
                         "Changing content_type to a different file type requires re-uploading the asset data");
        }
        asset.contentType = *contentType;
    }

    const Ordered current = metadataOf(asset.metadata);
    Ordered metadata = current;
    if (m_params.contains("expectedMetadata")) {
        // isDeepStrictEqual of the server: the same keys and values, in any key order.
        if (Json::parse(current.dump()) != m_params["expectedMetadata"]) {
            throw refuse(ErrorCode::Conflict, "Asset metadata changed. Reload it and try again.");
        }
    }
    if (withMetadata) {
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
    if (withTags) {
        if (!metadata.is_object()) metadata = Ordered::object();
        metadata["tags"] = std::move(normalizedTags);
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
    if (withTimelineId) asset.timelineId = timelineId;
    if (withSketchDocumentId) asset.sketchDocumentId = sketchDocumentId;
    if (withSize && !asset.hasProjectFile() && !asset.isExternal()) asset.size = sizeValue;
    if (withDuration) asset.duration = durationValue;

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
            "UPDATE nodetool_assets SET name = ?, parent_id = ?, favorite = ?, metadata = ?, workspace_path = ?, "
            "content_type = ?, size = ?, duration = ?, timeline_id = ?, sketch_document_id = ?, updated_at = ? "
            "WHERE id = ? AND user_id = ?",
            {asset.name, asset.parentId ? savesql::Cell(*asset.parentId) : savesql::Cell(nullptr), std::int64_t{asset.favorite ? 1 : 0},
             storedMetadata ? savesql::Cell(*storedMetadata) : savesql::Cell(nullptr),
             asset.workspacePath ? savesql::Cell(asset.file()) : savesql::Cell(nullptr),
             asset.contentType,
             asset.size ? savesql::Cell(*asset.size) : savesql::Cell(nullptr),
             asset.duration ? savesql::Cell(*asset.duration) : savesql::Cell(nullptr),
             asset.timelineId ? savesql::Cell(*asset.timelineId) : savesql::Cell(nullptr),
             asset.sketchDocumentId ? savesql::Cell(*asset.sketchDocumentId) : savesql::Cell(nullptr),
             updatedAt, asset.id, m_userId},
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
    const auto folderLocks = lockProjects({ref.projectId});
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
        const auto folderLocks = lockProjects({ref->projectId});
        deleted = deleteProjectDirectory(*ref);
        deleted.push_back(*id);
    } else {
        const Asset preview = requireAsset(*id);
        refuseSystem(preview);
        if (preview.isFolder() && listsByDirectory(preview.projectId)) {
            const auto folderLocks = lockProjects({preview.projectId});
            const Asset asset = requireAsset(preview.id);
            refuseSystem(asset);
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
        } else if (preview.isFolder()) {
            std::set<std::string> previewVisited;
            std::vector<Asset> previewTree;
            collectFolderTree(preview, previewVisited, previewTree);
            std::set<std::string> projectsToLock;
            for (const auto& member : previewTree) {
                if (member.hasProjectFile()) projectsToLock.insert(member.projectId);
            }
            const auto folderLocks = lockProjects(projectsToLock);
            const Asset asset = requireAsset(preview.id);
            refuseSystem(asset);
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
            gapnames::FolderLockSet folderLocks;
            if (preview.hasProjectFile()) folderLocks = lockProjects({preview.projectId});
            const Asset asset = requireAsset(preview.id);
            refuseSystem(asset);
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

// Parses optional `duration` (non-negative finite number or null).
void parseOptionalDuration(const Json& params, bool& present, std::optional<double>& out) {
    const auto it = params.find("duration");
    if (it == params.end()) {
        present = false;
        out = std::nullopt;
        return;
    }
    present = true;
    if (it->is_null()) {
        out = std::nullopt;
        return;
    }
    if (!it->is_number()) {
        throw refuse(ErrorCode::Validation, "duration must be a non-negative finite number or null");
    }
    const double value = it->get<double>();
    if (!std::isfinite(value) || value < 0.0) {
        throw refuse(ErrorCode::Validation, "duration must be a non-negative finite number or null");
    }
    out = value;
}

// relinkExternal of the router: an asset with a file in its project folder
// takes another file of the folder, or a copy of a file outside it. An
// external asset takes the new path. The id stays.
GapOutcome Write::relink() {
    if (!m_trusted) throw refuse(ErrorCode::GrantDenied, "assets.relinkExternal requires a trusted session");
    const auto id = optionalString("id");
    const auto path = optionalString("path");
    if (!id || id->empty() || !path) throw refuse(ErrorCode::Validation, "assets.relinkExternal needs an id and a path");
    bool withDuration = false;
    std::optional<double> duration;
    parseOptionalDuration(m_params, withDuration, duration);

    const Asset preview = requireAsset(*id);
    refuseSystem(preview);
    gapnames::FolderLockSet folderLocks;
    if (preview.hasProjectFile()) folderLocks = lockProjects({preview.projectId});
    Asset asset = requireAsset(preview.id);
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
        if (withDuration) {
            execute(m_db,
                    "UPDATE nodetool_assets SET workspace_path = ?, size = ?, duration = ?, metadata = ?, content_hash = NULL, updated_at = ? "
                    "WHERE id = ? AND user_id = ?",
                    {to, size, duration ? savesql::Cell(*duration) : savesql::Cell(nullptr), metadata.dump(), updatedAt, asset.id, m_userId},
                    "the asset row");
        } else {
            execute(m_db,
                    "UPDATE nodetool_assets SET workspace_path = ?, size = ?, metadata = ?, content_hash = NULL, updated_at = ? "
                    "WHERE id = ? AND user_id = ?",
                    {to, size, metadata.dump(), updatedAt, asset.id, m_userId}, "the asset row");
        }
    } else if (!asset.isExternal()) {
        throw refuse(ErrorCode::Validation, "Only an asset that references a file in place can be relinked");
    } else {
        const ExternalFile file = resolveExternalFile(*path);
        requireSameMediaKind(asset, baseName(wire::pathUtf8(file.path)));
        Ordered next = metadata.is_object() ? metadata : Ordered::object();
        next["external_size"] = file.facts.size;
        next["external_mtime"] = file.facts.mtimeMs;
        size = static_cast<std::int64_t>(file.facts.size);
        if (withDuration) {
            execute(m_db,
                    "UPDATE nodetool_assets SET external_path = ?, size = ?, duration = ?, metadata = ?, updated_at = ? "
                    "WHERE id = ? AND user_id = ?",
                    {wire::pathUtf8(file.path), size, duration ? savesql::Cell(*duration) : savesql::Cell(nullptr), next.dump(), updatedAt,
                     asset.id, m_userId},
                    "the asset row");
        } else {
            execute(m_db,
                    "UPDATE nodetool_assets SET external_path = ?, size = ?, metadata = ?, updated_at = ? "
                    "WHERE id = ? AND user_id = ?",
                    {wire::pathUtf8(file.path), size, next.dump(), updatedAt, asset.id, m_userId}, "the asset row");
        }
    }
    // The row names the new file: no copy is undone, and no old file is removed.
    copies.commit();
    // The thumbnail and the proxy were made from the previous file.
    deleteDerivedFiles(asset, false);
    event(asset, wire::Change::Updated, updatedAt);
    answerRow(asset.id);
    return std::move(m_out);
}

// assets.createExternal: link a local host file in place, deduplicating by
// (user_id, project_id, external_path, external_size, external_mtime).
GapOutcome Write::createExternal() {
    if (!m_trusted) throw refuse(ErrorCode::GrantDenied, "assets.createExternal requires a trusted session");
    const auto path = optionalString("path");
    if (!path || path->empty()) throw refuse(ErrorCode::Validation, "assets.createExternal needs a path");
    const ExternalFile file = resolveExternalFile(*path);
    const std::string resolvedPath = wire::pathUtf8(file.path);

    std::string projectId = "default";
    if (const auto it = m_params.find("projectId"); it != m_params.end() && !it->is_null()) {
        if (!it->is_string()) throw refuse(ErrorCode::Validation, "projectId must be a string or null");
        const std::string value = it->get<std::string>();
        if (!value.empty()) projectId = value;
    }
    if (projectId != "default" && !ownsProject(m_db, m_userId, projectId)) {
        throw refuse(ErrorCode::NotFound, "Project not found");
    }
    requireScope(projectId, "Project " + projectId);

    std::string name = baseName(resolvedPath);
    if (const auto it = m_params.find("name"); it != m_params.end() && !it->is_null()) {
        if (!it->is_string()) throw refuse(ErrorCode::Validation, "name must be a string");
        if (!it->get_ref<const std::string&>().empty()) name = it->get<std::string>();
    }
    std::string rawType;
    if (const auto it = m_params.find("contentType"); it != m_params.end() && !it->is_null()) {
        if (!it->is_string()) throw refuse(ErrorCode::Validation, "contentType must be a string");
        rawType = it->get<std::string>();
    }
    const std::string contentType = gapnames::normalizeContentType(rawType, name);

    std::string parentId = m_userId;
    if (const auto it = m_params.find("parentId"); it != m_params.end() && !it->is_null()) {
        if (!it->is_string()) throw refuse(ErrorCode::Validation, "parentId must be a string or null");
        if (!it->get_ref<const std::string&>().empty()) parentId = it->get<std::string>();
    }
    std::optional<std::string> workflowId;
    if (const auto it = m_params.find("workflowId"); it != m_params.end() && !it->is_null()) {
        if (!it->is_string()) throw refuse(ErrorCode::Validation, "workflowId must be a string or null");
        if (!it->get_ref<const std::string&>().empty()) workflowId = it->get<std::string>();
    }
    bool withDuration = false;
    std::optional<double> duration;
    parseOptionalDuration(m_params, withDuration, duration);

    Ordered metadata = Ordered::object();
    if (const auto it = m_params.find("metadata"); it != m_params.end() && !it->is_null()) {
        if (!it->is_object()) throw refuse(ErrorCode::Validation, "metadata must be an object");
        metadata = Ordered::parse(it->dump(), nullptr, false);
    }

    const std::string answeredTarget = store::answeredProject(m_userId, projectId);
    for (const Asset& existing :
         selectAssets(m_db, "SELECT * FROM nodetool_assets WHERE user_id = ? AND external_path = ?", {m_userId, resolvedPath})) {
        if (existing.projectId != projectId && store::answeredProject(m_userId, existing.projectId) != answeredTarget) continue;
        const Ordered meta = metadataOf(existing.metadata);
        if (!meta.is_object()) continue;
        const auto szIt = meta.find("external_size");
        const auto mtIt = meta.find("external_mtime");
        if (szIt == meta.end() || !szIt->is_number() || mtIt == meta.end() || !mtIt->is_number()) continue;
        const double recSize = szIt->get<double>();
        const double recMtime = mtIt->get<double>();
        if (std::isfinite(recSize) && recSize >= 0.0 && static_cast<std::uint64_t>(recSize) == file.facts.size &&
            std::isfinite(recMtime) && std::trunc(recMtime) == std::trunc(file.facts.mtimeMs)) {
            m_out.result = {{"reused", true}};
            answerRow(existing.id);
            return std::move(m_out);
        }
    }

    metadata["external_size"] = file.facts.size;
    metadata["external_mtime"] = file.facts.mtimeMs;
    const std::string id = transport::randomHex32();
    const std::string now = store::nowIso();
    execute(m_db,
            "INSERT INTO nodetool_assets (id, user_id, project_id, parent_id, name, content_type, external_path, size, duration, "
            "metadata, workflow_id, favorite, created_at, updated_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)",
            {id, m_userId, projectId, parentId, name, contentType, resolvedPath, static_cast<std::int64_t>(file.facts.size),
             duration ? savesql::Cell(*duration) : savesql::Cell(nullptr), metadata.dump(),
             workflowId ? savesql::Cell(*workflowId) : savesql::Cell(nullptr), now, now},
            "the external asset row");
    Asset created;
    created.id = id;
    created.projectId = projectId;
    event(created, wire::Change::Created, now);
    m_out.result = {{"reused", false}};
    answerRow(id);
    return std::move(m_out);
}

// Collect all projects reachable from `assetId` via entity marker references
// so FolderLocks can be acquired upfront in deterministic sorted order.
void Write::collectCopyProjects(const std::string& assetId, std::set<std::string>& visited, std::set<std::string>& projects) const {
    const auto found = findAsset(m_db, m_userId, assetId);
    if (!found || !visited.insert(found->id).second) return;
    projects.insert(found->projectId);
    const Ordered meta = metadataOf(found->metadata);
    if (!meta.is_object()) return;
    const auto markerIt = meta.find("nodetool_entity");
    if (markerIt == meta.end() || !markerIt->is_object()) return;
    if (const auto refIt = markerIt->find("reference_asset_id"); refIt != markerIt->end() && refIt->is_string()) {
        const std::string ref = trimmed(refIt->get<std::string>());
        if (!ref.empty()) collectCopyProjects(ref, visited, projects);
    }
    if (const auto loraIt = markerIt->find("lora"); loraIt != markerIt->end() && loraIt->is_object()) {
        if (const auto loraAsset = loraIt->find("asset_id"); loraAsset != loraIt->end() && loraAsset->is_string()) {
            const std::string ref = loraAsset->get<std::string>();
            if (!ref.empty()) collectCopyProjects(ref, visited, projects);
        }
    }
}

std::optional<fs::path> Write::locateSourceBytes(const Asset& source) const {
    if (source.hasProjectFile()) {
        if (const auto folder = store::folderOf(m_db, m_userId, source.projectId)) {
            if (const auto stored = gapnames::pathUnder(folder->folder, source.file())) {
                if (auto real = gapnames::fileInside(folder->folder, *stored)) return real;
            }
        }
    }
    if (source.externalPath && !source.externalPath->empty()) {
        if (auto real = gapnames::verifiedExternalPath(*source.externalPath, metadataOf(source.metadata))) return real;
    }
    for (const fs::path& candidate : gapnames::legacyFiles(m_assetsDir, source.userId, source.id, source.contentType)) {
        if (auto real = gapnames::fileInside(m_assetsDir, candidate)) return real;
    }
    return std::nullopt;
}

Write::CopyResult Write::copyAssetRecursive(const std::string& assetId, const Index& destIndex, std::set<std::string>& visiting,
                                            FileChanges& changes, std::vector<wire::ChangeEvent>& createdEvents) {
    const Asset source = requireAsset(assetId);
    // Already belongs to destination project (including Personal alias resolution).
    if (source.projectId == destIndex.projectId) return {source.id, false};
    if (const auto srcFolder = store::folderOf(m_db, m_userId, source.projectId);
        srcFolder && srcFolder->projectId == destIndex.projectId) {
        return {source.id, false};
    }
    if (source.isFolder()) {
        throw refuse(ErrorCode::Validation, (source.name.empty() ? source.id : source.name) + " is a folder; only files can be copied into a project");
    }
    if (visiting.contains(source.id)) {
        throw refuse(ErrorCode::Validation, "Asset " + source.id + " references itself");
    }

    const auto sourceFile = locateSourceBytes(source);
    const auto sourceFacts = sourceFile ? gapfiles::factsOf(*sourceFile) : std::nullopt;
    const auto sourceHashes = (sourceFacts && sourceFacts->regular) ? gapnames::hashesOf(*sourceFile, sourceFacts->size) : std::nullopt;
    if (!sourceFile || !sourceFacts || !sourceHashes) {
        throw refuse(ErrorCode::Validation, (source.name.empty() ? source.id : source.name) + " has no stored media to copy");
    }
    const std::string& hash = sourceHashes->partial;

    // Deduplicate against an earlier copy of the same unchanged source in the destination project.
    {
        Statement q(m_db,
                    "SELECT id, metadata FROM nodetool_assets WHERE user_id = ? AND project_id = ? "
                    "AND metadata IS NOT NULL AND instr(metadata, 'copied_from_asset_id') > 0");
        q.text(m_userId).text(destIndex.projectId);
        while (q.row()) {
            const Row row = q.all();
            const Ordered meta = metadataOf(savesql::optionalText(row, "metadata"));
            if (!meta.is_object()) continue;
            const auto fromIt = meta.find("copied_from_asset_id");
            const auto hashIt = meta.find("copied_from_hash");
            if (fromIt != meta.end() && fromIt->is_string() && fromIt->get_ref<const std::string&>() == source.id &&
                hashIt != meta.end() && hashIt->is_string() && hashIt->get_ref<const std::string&>() == hash) {
                return {savesql::textOf(row, "id"), false};
            }
        }
        store::requireOk(m_db, q, "copy deduplication lookup");
    }

    static constexpr std::array<std::string_view, 12> kSourceFileKeys{
        "workspace_size", "workspace_mtime", "workspace_hash", "workspace_offline",
        "workspace_move_target", "workspace_move_source", "workspace_move_published",
        "external_size", "external_mtime", "collect_path",
        "copied_from_asset_id", "copied_from_hash"};
    Ordered nextMeta = Ordered::object();
    if (const Ordered srcMeta = metadataOf(source.metadata); srcMeta.is_object()) {
        for (const auto& [k, v] : srcMeta.items()) {
            if (std::find(kSourceFileKeys.begin(), kSourceFileKeys.end(), k) == kSourceFileKeys.end()) {
                nextMeta[k] = v;
            }
        }
    }

    // Recursively copy assets named by entity markers (reference_asset_id, lora.asset_id).
    if (const auto markerIt = nextMeta.find("nodetool_entity"); markerIt != nextMeta.end() && markerIt->is_object()) {
        std::set<std::string> inside = visiting;
        inside.insert(source.id);
        if (const auto refIt = markerIt->find("reference_asset_id"); refIt != markerIt->end() && refIt->is_string()) {
            const std::string ref = trimmed(refIt->get<std::string>());
            if (!ref.empty()) {
                (*markerIt)["reference_asset_id"] =
                    copyAssetRecursive(ref, destIndex, inside, changes, createdEvents).assetId;
            }
        }
        if (const auto loraIt = markerIt->find("lora"); loraIt != markerIt->end() && loraIt->is_object()) {
            if (const auto loraAsset = loraIt->find("asset_id"); loraAsset != loraIt->end() && loraAsset->is_string()) {
                const std::string ref = loraAsset->get<std::string>();
                if (!ref.empty()) {
                    (*loraIt)["asset_id"] =
                        copyAssetRecursive(ref, destIndex, inside, changes, createdEvents).assetId;
                }
            }
        }
    }

    nextMeta["copied_from_asset_id"] = source.id;
    nextMeta["copied_from_hash"] = hash;

    const std::string stem = gapnames::fileStem(source.name, source.contentType);
    const std::string ext = gapnames::fileExtension(source.contentType);
    const std::string claimed = claimFile(destIndex, destIndex.projectId, std::string(kImportedDir), stem, ext, *sourceFile);
    const fs::path copiedFile = underRoot(destIndex.folder(), claimed);
    changes.add({}, copiedFile);
    const auto placedFacts = gapfiles::factsOf(copiedFile);
    if (!placedFacts || !placedFacts->regular) {
        throw refuse(ErrorCode::Internal, "The copied file " + claimed + " is not reachable after copy");
    }

    const std::string finalMeta = gapnames::withFingerprint(nextMeta, *placedFacts, hash).dump();
    const std::string newId = transport::randomHex32();
    const std::string now = store::nowIso();
    execute(m_db,
            "INSERT INTO nodetool_assets (id, user_id, project_id, parent_id, name, content_type, workspace_path, size, duration, "
            "metadata, favorite, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)",
            {newId, m_userId, destIndex.projectId, m_userId, source.name, source.contentType, claimed,
             static_cast<std::int64_t>(placedFacts->size),
             source.duration ? savesql::Cell(*source.duration) : savesql::Cell(nullptr),
             finalMeta, now, now},
            "the copied asset row");
    createdEvents.push_back(gapnames::eventOf("asset", newId, destIndex.projectId, wire::Change::Created, now, m_userId));
    return {newId, true};
}

// assets.copyToProject: copy an asset into target project's Imported/ with
// copied_from_asset_id/copied_from_hash dedup and recursive entity-marker copying.
GapOutcome Write::copyToProject() {
    auto assetId = optionalString("assetId");
    if (!assetId || assetId->empty()) assetId = optionalString("id");
    const auto projectId = optionalString("projectId");
    if (!assetId || assetId->empty() || !projectId || projectId->empty()) {
        throw refuse(ErrorCode::Validation, "assets.copyToProject needs an assetId and a projectId");
    }
    if (*projectId != "default" && !ownsProject(m_db, m_userId, *projectId)) {
        throw refuse(ErrorCode::NotFound, "Project not found");
    }
    const auto destFolder = store::folderOf(m_db, m_userId, *projectId);
    if (!destFolder) throw refuse(ErrorCode::Unavailable, std::string(kFolderUnreachable));
    requireScope(destFolder->projectId, "Project " + destFolder->projectId);

    // Acquire FolderLocks for destination + all transitively referenced source projects in sorted order.
    std::set<std::string> visitedProjects;
    std::set<std::string> projectsToLock{destFolder->projectId};
    collectCopyProjects(*assetId, visitedProjects, projectsToLock);
    const auto folderLocks = lockProjects(projectsToLock);

    Index destIndex;
    destIndex.projectId = destFolder->projectId;
    destIndex.root = destFolder->folder;
    destIndex.declared = declaredNested(destIndex.folder());

    FileChanges changes;
    std::vector<wire::ChangeEvent> createdEvents;
    savesql::Transaction transaction(m_db);
    if (!transaction.open()) throw refuse(ErrorCode::Busy, "the database is busy");
    std::set<std::string> visiting;
    const CopyResult copied = copyAssetRecursive(*assetId, destIndex, visiting, changes, createdEvents);
    if (!transaction.commit()) throw refuse(ErrorCode::Internal, "the copied asset rows were not committed");
    changes.commit();
    for (auto& ev : createdEvents) m_out.events.push_back(std::move(ev));
    m_out.result = {{"copied", copied.copied}};
    answerRow(copied.assetId);
    return std::move(m_out);
}

// assets.moveToProject: copy the asset's project file into the destination
// project's matching directory with exclusive create, update project_id and
// workspace_path in one transaction, unlink source file after commit.
GapOutcome Write::moveToProject() {
    auto assetId = optionalString("assetId");
    if (!assetId || assetId->empty()) assetId = optionalString("id");
    const auto projectId = optionalString("projectId");
    if (!assetId || assetId->empty() || !projectId || projectId->empty()) {
        throw refuse(ErrorCode::Validation, "assets.moveToProject needs an assetId and a projectId");
    }
    const Asset preview = requireAsset(*assetId);
    refuseSystem(preview);
    if (*projectId != "default" && !ownsProject(m_db, m_userId, *projectId)) {
        throw refuse(ErrorCode::NotFound, "Project not found");
    }
    const auto destFolder = store::folderOf(m_db, m_userId, *projectId);
    if (!destFolder) throw refuse(ErrorCode::Unavailable, std::string(kFolderUnreachable));
    requireScope(destFolder->projectId, "Project " + destFolder->projectId);

    // Deterministic sorted (userId, projectId) locking across source and destination projects.
    const auto folderLocks = lockProjects({preview.projectId, destFolder->projectId});

    Asset asset = requireAsset(preview.id);
    refuseSystem(asset);
    if (!asset.hasProjectFile()) {
        if (asset.projectId != destFolder->projectId) {
            savesql::Transaction transaction(m_db);
            if (!transaction.open()) throw refuse(ErrorCode::Busy, "the database is busy");
            const std::string updatedAt = store::nextIsoAfter(asset.updatedAt);
            execute(m_db, "UPDATE nodetool_assets SET project_id = ?, updated_at = ? WHERE id = ? AND user_id = ?",
                    {destFolder->projectId, updatedAt, asset.id, m_userId}, "the asset row");
            if (!transaction.commit()) throw refuse(ErrorCode::Internal, "the asset row was not written");
            asset.projectId = destFolder->projectId;
            event(asset, wire::Change::Updated, updatedAt);
        }
        answerRow(asset.id);
        return std::move(m_out);
    }

    const auto srcFolder = store::folderOf(m_db, m_userId, asset.projectId);
    if (!srcFolder) throw refuse(ErrorCode::Unavailable, std::string(kFolderUnreachable));
    if (srcFolder->projectId == destFolder->projectId) {
        if (asset.projectId != destFolder->projectId) {
            savesql::Transaction transaction(m_db);
            if (!transaction.open()) throw refuse(ErrorCode::Busy, "the database is busy");
            const std::string updatedAt = store::nextIsoAfter(asset.updatedAt);
            execute(m_db, "UPDATE nodetool_assets SET project_id = ?, updated_at = ? WHERE id = ? AND user_id = ?",
                    {destFolder->projectId, updatedAt, asset.id, m_userId}, "the asset row");
            if (!transaction.commit()) throw refuse(ErrorCode::Internal, "the asset row was not written");
            asset.projectId = destFolder->projectId;
            event(asset, wire::Change::Updated, updatedAt);
        }
        answerRow(asset.id);
        return std::move(m_out);
    }

    Index srcIndex;
    srcIndex.projectId = srcFolder->projectId;
    srcIndex.root = srcFolder->folder;
    srcIndex.declared = declaredNested(srcIndex.folder());
    const std::string oldPath = asset.file();
    if (holds(srcIndex, oldPath)) {
        throw refuse(ErrorCode::Validation, "The file " + oldPath + " is in the folder of another project");
    }
    const auto srcStored = gapnames::pathUnder(srcFolder->folder, oldPath);
    const auto srcReal = srcStored ? gapnames::fileInside(srcFolder->folder, *srcStored) : std::nullopt;
    if (!srcReal) {
        throw refuse(ErrorCode::NotFound, "The file " + oldPath + " is not in the project folder");
    }

    Index destIndex;
    destIndex.projectId = destFolder->projectId;
    destIndex.root = destFolder->folder;
    destIndex.declared = declaredNested(destIndex.folder());

    const SplitPath at = splitPath(oldPath);
    FileChanges changes;
    const std::string newPath = claimFile(destIndex, destFolder->projectId, at.directory, at.stem, at.extension, *srcReal);
    const fs::path copiedFile = underRoot(destFolder->folder, newPath);
    // Keep empty `from` so commit() does not raw-unlink; we unlink source via PinnedDir no-follow below.
    changes.add({}, copiedFile);

    Ordered metadata = metadataOf(asset.metadata);
    if (metadata.is_object() && metadata.contains("workspace_mtime")) {
        if (const auto info = gapfiles::factsOf(copiedFile)) metadata["workspace_mtime"] = info->mtimeMs;
    }
    const std::optional<std::string> storedMetadata = metadata.is_null() ? std::nullopt : std::optional<std::string>(metadata.dump());
    const std::string updatedAt = store::nextIsoAfter(asset.updatedAt);

    {
        savesql::Transaction transaction(m_db);
        if (!transaction.open()) throw refuse(ErrorCode::Busy, "the database is busy");
        execute(m_db,
                "UPDATE nodetool_assets SET project_id = ?, workspace_path = ?, metadata = ?, updated_at = ? "
                "WHERE id = ? AND user_id = ?",
                {destFolder->projectId, newPath,
                 storedMetadata ? savesql::Cell(*storedMetadata) : savesql::Cell(nullptr),
                 updatedAt, asset.id, m_userId},
                "the moved asset row");
        if (!transaction.commit()) throw refuse(ErrorCode::Internal, "the moved asset row was not committed");
    }
    changes.commit();
    if (const auto srcRootDir = gapfiles::PinnedDir::openNoFollow(srcFolder->folder)) {
        (void)srcRootDir->unlinkRelativeNoFollow(wire::pathFromUtf8(oldPath));
    }
    asset.projectId = destFolder->projectId;
    asset.workspacePath = newPath;
    event(asset, wire::Change::Updated, updatedAt);
    answerRow(asset.id);
    return std::move(m_out);
}

// assets.collectLinked: copy one or all linked (external_path) assets of a
// project into Imported/ with collect_path crash reservation, verify partial
// hash, switch row to workspace_path, and clear external_path and link keys.
GapOutcome Write::collectLinked() {
    if (!m_trusted) throw refuse(ErrorCode::GrantDenied, "assets.collectLinked requires a trusted session");
    const auto projectId = optionalString("projectId");
    if (!projectId || projectId->empty()) {
        throw refuse(ErrorCode::Validation, "assets.collectLinked needs a projectId");
    }
    std::optional<std::string> singleAssetId;
    if (const auto it = m_params.find("assetId"); it != m_params.end() && !it->is_null()) {
        if (!it->is_string() || it->get_ref<const std::string&>().empty()) {
            throw refuse(ErrorCode::Validation, "assetId must be a non-empty string or null");
        }
        singleAssetId = it->get<std::string>();
    }
    if (*projectId != "default" && !ownsProject(m_db, m_userId, *projectId)) {
        throw refuse(ErrorCode::NotFound, "Project not found");
    }
    const auto folder = store::folderOf(m_db, m_userId, *projectId);
    if (!folder) throw refuse(ErrorCode::Unavailable, std::string(kFolderUnreachable));
    requireScope(folder->projectId, "Project " + folder->projectId);

    const auto folderLocks = lockProjects({folder->projectId});

    std::vector<Asset> linked;
    if (singleAssetId) {
        Asset one = requireAsset(*singleAssetId);
        const std::string answeredTarget = store::answeredProject(m_userId, folder->projectId);
        if (one.projectId != folder->projectId && one.projectId != *projectId &&
            store::answeredProject(m_userId, one.projectId) != answeredTarget) {
            throw refuse(ErrorCode::NotFound, "Asset not found in project");
        }
        if (one.isExternal() && !one.isFolder()) linked.push_back(std::move(one));
    } else {
        std::vector<std::string> projectValues;
        const std::string projectClause = store::projectCondition("project_id", m_userId, folder->projectId, projectValues);
        std::vector<std::string> params{m_userId};
        params.insert(params.end(), projectValues.begin(), projectValues.end());
        linked = selectAssets(m_db,
                              "SELECT * FROM nodetool_assets WHERE user_id = ? AND " + projectClause +
                                  " AND external_path IS NOT NULL AND external_path != '' AND content_type != 'folder' "
                                  "ORDER BY created_at ASC, id ASC",
                              params);
    }

    Index destIndex;
    destIndex.projectId = folder->projectId;
    destIndex.root = folder->folder;
    destIndex.declared = declaredNested(destIndex.folder());

    Json copied = Json::array();
    Json skipped = Json::array();
    Json failedArr = Json::array();

    const auto setCollectPath = [&](const std::string& id, const std::optional<std::string>& relPath) {
        const auto cur = findAsset(m_db, m_userId, id);
        if (!cur) return;
        Ordered meta = metadataOf(cur->metadata);
        if (!meta.is_object()) meta = Ordered::object();
        if (relPath) meta["collect_path"] = *relPath;
        else meta.erase("collect_path");
        execute(m_db, "UPDATE nodetool_assets SET metadata = ? WHERE id = ? AND user_id = ?",
                {meta.dump(), id, m_userId}, "collect_path reservation");
    };

    for (const Asset& candidate : linked) {
        const auto fresh = findAsset(m_db, m_userId, candidate.id);
        if (!fresh || !fresh->isExternal()) continue;

        const Ordered freshMeta = metadataOf(fresh->metadata);
        const auto sourcePath = gapnames::verifiedExternalPath(*fresh->externalPath, freshMeta);
        if (!sourcePath) {
            skipped.push_back({{"id", fresh->id},
                               {"name", fresh->name},
                               {"reason", "The linked file is missing or changed since it was linked"}});
            continue;
        }

        std::string targetRel;
        try {
            const auto sourceFacts = gapfiles::factsOf(*sourcePath);
            const auto sourceHashes =
                (sourceFacts && sourceFacts->regular) ? gapnames::hashesOf(*sourcePath, sourceFacts->size) : std::nullopt;
            if (!sourceFacts || !sourceHashes) {
                throw refuse(ErrorCode::Internal, "Could not read linked source file");
            }

            // Reuse a crash-reserved `collect_path` copy if it still matches the linked source hash.
            if (freshMeta.is_object()) {
                if (const auto cpIt = freshMeta.find("collect_path");
                    cpIt != freshMeta.end() && cpIt->is_string() && !cpIt->get_ref<const std::string&>().empty()) {
                    if (const auto key = workspaceKey(cpIt->get<std::string>())) {
                        Statement owners(m_db, "SELECT 1 FROM nodetool_assets WHERE user_id = ? AND project_id = ? AND workspace_path = ?");
                        if (!owners.text(m_userId).text(folder->projectId).text(*key).row()) {
                            if (const auto stored = gapnames::pathUnder(folder->folder, *key)) {
                                if (const auto real = gapnames::fileInside(folder->folder, *stored)) {
                                    const auto pFacts = gapfiles::factsOf(*real);
                                    const auto pHashes = (pFacts && pFacts->regular) ? gapnames::hashesOf(*real, pFacts->size) : std::nullopt;
                                    if (pHashes && pHashes->partial == sourceHashes->partial) {
                                        targetRel = *key;
                                    }
                                }
                            }
                        }
                    }
                }
            }

            if (targetRel.empty()) {
                const std::string stem = gapnames::fileStem(fresh->name, fresh->contentType);
                const std::string ext = gapnames::fileExtension(fresh->contentType);
                targetRel = claimFile(destIndex, folder->projectId, std::string(kImportedDir), stem, ext, *sourcePath);
                setCollectPath(fresh->id, targetRel);
            }

            const fs::path targetFull = underRoot(folder->folder, targetRel);
            const auto copyFacts = gapfiles::factsOf(targetFull);
            const auto copyHashes =
                (copyFacts && copyFacts->regular) ? gapnames::hashesOf(targetFull, copyFacts->size) : std::nullopt;
            if (!copyFacts || !copyHashes || copyHashes->partial != sourceHashes->partial) {
                throw refuse(ErrorCode::Internal, "The copy does not match the linked file");
            }
            const auto recheckedSource = gapnames::verifiedExternalPath(*fresh->externalPath, freshMeta);
            if (!recheckedSource || *recheckedSource != *sourcePath) {
                throw refuse(ErrorCode::Conflict, "The linked file changed while it was copied");
            }

            savesql::Transaction transaction(m_db);
            if (!transaction.open()) throw refuse(ErrorCode::Busy, "the database is busy");
            const auto current = findAsset(m_db, m_userId, fresh->id);
            if (!current || current->externalPath != fresh->externalPath) {
                throw refuse(ErrorCode::Conflict, "The asset was relinked or deleted while it was copied");
            }
            Ordered cleaned = Ordered::object();
            if (const Ordered curMeta = metadataOf(current->metadata); curMeta.is_object()) {
                for (const auto& [k, v] : curMeta.items()) {
                    if (k != "external_size" && k != "external_mtime" && k != "collect_path") cleaned[k] = v;
                }
            }
            const std::string finalMeta = gapnames::withFingerprint(cleaned, *copyFacts, copyHashes->partial).dump();
            const std::string updatedAt = store::nextIsoAfter(current->updatedAt);
            execute(m_db,
                    "UPDATE nodetool_assets SET workspace_path = ?, external_path = NULL, project_id = ?, size = ?, "
                    "metadata = ?, updated_at = ? WHERE id = ? AND user_id = ?",
                    {targetRel, folder->projectId, static_cast<std::int64_t>(copyFacts->size), finalMeta, updatedAt,
                     current->id, m_userId},
                    "collected asset row");
            if (!transaction.commit()) throw refuse(ErrorCode::Internal, "the collected asset row was not committed");

            Asset updatedAsset = *current;
            updatedAsset.projectId = folder->projectId;
            updatedAsset.workspacePath = targetRel;
            updatedAsset.externalPath = std::nullopt;
            event(updatedAsset, wire::Change::Updated, updatedAt);
            copied.push_back({{"id", current->id}, {"name", current->name}, {"workspace_path", targetRel}});
        } catch (const std::exception& error) {
            if (!targetRel.empty()) {
                if (const auto targetFull = gapnames::pathUnder(folder->folder, targetRel)) {
                    gapfiles::removeFile(*targetFull);
                }
                try {
                    setCollectPath(fresh->id, std::nullopt);
                } catch (...) {  // NOLINT(bugprone-empty-catch): best-effort reservation cleanup after collect failure
                }
            }
            failedArr.push_back({{"id", fresh->id}, {"name", fresh->name}, {"reason", error.what()}});
        }
    }

    m_out.result = {{"copied", std::move(copied)},
                    {"skipped", std::move(skipped)},
                    {"failed", std::move(failedArr)},
                    {"interrupted", false}};
    return std::move(m_out);
}

} // namespace

bool handles(std::string_view method) {
    return method == "assets.createFolder" || method == "assets.delete" || method == "assets.relinkExternal" ||
           method == "assets.updateMetadata" || method == "assets.createExternal" ||
           method == "assets.copyToProject" || method == "assets.moveToProject" ||
           method == "assets.collectLinked";
}

GapOutcome run(sqlite3* db, const std::filesystem::path& database, const std::filesystem::path& assetsDir,
               const GapRequest& request) {
    try {
        Write write(db, database, assetsDir, request);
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
