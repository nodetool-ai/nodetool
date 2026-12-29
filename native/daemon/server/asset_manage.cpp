#include "asset_manage.h"

#include "asset_reference_store.h"
#include "document_live_store.h"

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
constexpr std::string_view kStagingDir = ".nodetool/staging";
// claimFile of project-asset.ts tries this many suffixes.
constexpr int kMaxFileSuffix = 100000;
constexpr std::size_t kMaxCopyDepth = 64;
constexpr std::size_t kMaxCopyNodes = 1024;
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
          m_scope(store::Scope::of(request.params)), m_trusted(request.trusted) {}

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

    // A pinned copy of a file this write made, and the optional original file it
    // replaces. Both rollback (~FileChanges) and post-commit cleanup (commit())
    // use PinnedDir no-follow handles with identity verification (CPP-2, CPP-32).
    struct PinnedFileRef {
        fs::path root;
        std::string relPath;
        std::optional<gapfiles::FileFacts> facts;
        std::string sha256;
    };
    struct FileChange {
        std::optional<PinnedFileRef> from;
        PinnedFileRef copy;
    };
    class FileChanges {
    public:
        FileChanges() = default;
        FileChanges(const FileChanges&) = delete;
        FileChanges& operator=(const FileChanges&) = delete;
        ~FileChanges() {
            if (m_committed) return;
            for (auto it = m_changes.rbegin(); it != m_changes.rend(); ++it) (void)removePinned(it->copy);
        }
        void add(std::optional<PinnedFileRef> from, PinnedFileRef copy) {
            m_changes.push_back({std::move(from), std::move(copy)});
        }
        bool rollback() noexcept {
            if (m_committed) return true;
            m_committed = true;
            bool allClean = true;
            for (auto it = m_changes.rbegin(); it != m_changes.rend(); ++it) {
                if (!removePinned(it->copy)) allClean = false;
            }
            return allClean;
        }
        void commit() {
            m_committed = true;
            for (const auto& change : m_changes) {
                if (change.from) (void)removePinned(*change.from);
            }
        }

    private:
        static bool removePinned(const PinnedFileRef& ref) noexcept {
            try {
                if (ref.root.empty() || ref.relPath.empty()) return true;
                const auto rootDir = gapfiles::PinnedDir::openNoFollow(ref.root);
                if (!rootDir) return false;
                const std::string parentRel = parentDirectory(ref.relPath);
                const std::string leaf = directoryName(ref.relPath);
                const auto parentDir =
                    rootDir->openRelativeDir(parentRel.empty() ? fs::path() : wire::pathFromUtf8(parentRel));
                if (!parentDir) return false;
                if (ref.facts) {
                    const auto res = parentDir->unlinkIfIdentityMatches(leaf, ref.facts->device, ref.facts->inode, ref.sha256);
                    return res != gapfiles::DisposeResult::Failed;
                }
                const bool removed = parentDir->unlinkEntry(leaf);
                (void)parentDir->sync();
                return removed;
            } catch (...) {
                // Best-effort cleanup in destructor/post-commit path.
                return false;
            }
        }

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

    // Folder lock helpers (Q5 / CPP-7): always acquired BEFORE opening SQLite transactions,
    // in deterministic sorted (userId, projectId) order, with lock-and-reverify loop.
    std::string lockProjectIdFor(const std::string& projectId) const;
    gapnames::FolderLockSet lockProjects(const std::set<std::string>& projectIds) const;
    template <typename ComputeFn>
    gapnames::FolderLockSet acquireMatchingLocks(ComputeFn&& computeNeeded) const {
        std::set<std::string> locked;
        gapnames::FolderLockSet locks;
        for (int attempt = 0; attempt < 8; ++attempt) {
            std::set<std::string> rawNeeded = computeNeeded();
            std::set<std::string> canonicalNeeded;
            for (const std::string& pid : rawNeeded) {
                if (!pid.empty()) canonicalNeeded.insert(lockProjectIdFor(pid));
            }
            if (canonicalNeeded == locked) return locks;
            locks = gapnames::FolderLockSet{};
            locked.clear();
            locks = lockProjects(canonicalNeeded);
            locked = std::move(canonicalNeeded);
        }
        throw refuse(ErrorCode::Busy, "project membership changed concurrently while acquiring folder locks");
    }

    struct ClaimedFile {
        std::string relPath;
        gapfiles::FileFacts facts{};
    };
    void collectCopyProjectsIterative(const std::string& rootAssetId, std::set<std::string>& projects) const;
    std::optional<fs::path> locateSourceBytes(const Asset& source) const;
    std::string chooseFreeFilePath(const Index& index, const std::string& projectId, const std::string& directory,
                                   const std::string& stem, const std::string& extension,
                                   const std::set<std::string>& extraReserved = {}) const;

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
    bool projectHasPathOwner(const std::string& projectId, const fs::path& root, const std::string& targetKey,
                             const std::string& excludeAssetId = {}) const;

    // Nested folders: the folder of another project inside this one.
    static bool isNested(const Index& index, const std::string& key);
    static bool holds(const Index& index, const std::string& key);
    static bool covers(const Index& index, const std::string& key);
    static bool holdsReserved(const Index& index, const std::string& key);

    // Files.
    ClaimedFile claimFile(const Index& index, const std::string& projectId, const std::string& directory, const std::string& stem,
                          const std::string& extension, const fs::path& source) const;
    std::optional<std::string> relocate(const Index& index, Asset& asset, const SplitPath& to, Ordered& metadata, FileChanges& changes) const;
    std::string createProjectDirectory(const Index& index, const std::string& parent, const std::string& name) const;
    std::string moveProjectDirectory(const std::string& projectId, const std::string& from, const std::string& to);
    std::vector<std::string> deleteProjectDirectory(const DirectoryRef& ref, bool clearUndoReferences,
                                                    std::set<std::string>& gcProjects,
                                                    std::unordered_set<std::string>& gcHashes);
    void collectFolderTree(const Asset& folder, std::set<std::string>& visited, std::vector<Asset>& tree);
    void requireDeletable(const Asset& asset) const;
    struct PendingFileDeletion {
        fs::path root;
        std::string relPath;
    };
    std::optional<PendingFileDeletion> prepareAssetFileDeletion(const Asset& asset) const;
    bool deleteAssetRowInTx(const Asset& asset, std::unordered_set<std::string>* removedBlobHashesOut = nullptr);
    void emitUndoHistoryInvalidations(const std::vector<UndoReferenceHit>& undoHits);
    void collectUndoHitProjects(const std::vector<UndoReferenceHit>& undoHits, std::set<std::string>& gcProjects) const;
    void cleanupDeletedAssetFiles(const Asset& asset, const std::optional<PendingFileDeletion>& fileDeletion) const;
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

bool Write::projectHasPathOwner(const std::string& projectId, const fs::path& root, const std::string& targetKey,
                                const std::string& excludeAssetId) const {
    std::vector<std::string> projVals;
    const std::string projClause = store::projectCondition("project_id", m_userId, projectId, projVals);
    Statement rows(m_db, "SELECT id, workspace_path FROM nodetool_assets WHERE user_id = ? AND " + projClause +
                             " AND workspace_path IS NOT NULL AND workspace_path != '' AND content_type != 'folder'");
    rows.text(m_userId);
    for (const auto& v : projVals) rows.text(v);
    while (rows.row()) {
        const Row r = rows.all();
        const std::string rid = savesql::textOf(r, "id");
        if (!excludeAssetId.empty() && rid == excludeAssetId) continue;
        if (gapnames::isSameProjectPathAlias(root, savesql::textOf(r, "workspace_path"), targetKey)) return true;
    }
    store::requireOk(m_db, rows, "the check for an existing workspace path");
    return false;
}

std::string Write::chooseFreeFilePath(const Index& index, const std::string& projectId, const std::string& directory,
                                      const std::string& stem, const std::string& extension,
                                      const std::set<std::string>& extraReserved) const {
    const fs::path& root = index.folder();
    if (!directory.empty() && covers(index, directory)) {
        throw refuse(ErrorCode::Validation, "Path '" + directory + "' is in the folder of another project inside this one. Its files belong to that "
                                            "project. Open that project to use them.");
    }
    const auto rootDir = gapfiles::PinnedDir::openNoFollow(root);
    if (!rootDir) throw refuse(ErrorCode::GrantDenied, "The project folder cannot be opened safely without symlinks");
    std::set<std::string> taken;
    for (const auto& r : extraReserved) taken.insert(gapfiles::foldPathCaseInsensitive(r));
    if (const auto dirPinned = rootDir->openRelativeDir(directory.empty() ? fs::path() : wire::pathFromUtf8(directory))) {
        if (const auto names = dirPinned->listEntryNames()) {
            for (const auto& n : *names) taken.insert(gapfiles::foldPathCaseInsensitive(n));
        }
    } else if (!directory.empty()) {
        // Verify no existing ancestor along `directory` is a symlink or non-directory (CPP-2).
        std::optional<gapfiles::PinnedDir> cur = rootDir->duplicate();
        std::size_t pos = 0;
        while (cur && pos < directory.size()) {
            const std::size_t slash = std::min(directory.find('/', pos), directory.size());
            const std::string part = directory.substr(pos, slash - pos);
            pos = slash + 1;
            if (part.empty()) continue;
            const auto st = cur->statEntry(part);
            if (st.status == gapfiles::FileFactsStatus::NotFound) break;
            cur = cur->openChildDir(part);
            if (!cur) throw refuse(ErrorCode::Validation, "Destination directory '" + directory + "' traverses a symlink or non-directory");
        }
    }
    const std::string suffix = extension.empty() ? std::string() : "." + extension;
    for (int n = 1; n <= kMaxFileSuffix; ++n) {
        const std::string fileName = (n == 1 ? stem : stem + "-" + std::to_string(n)) + suffix;
        if (taken.contains(gapfiles::foldPathCaseInsensitive(fileName))) continue;
        const auto key = workspaceKey(joinDirectory(directory, fileName));
        if (!key) throw keyRefusal(joinDirectory(directory, fileName));
        taken.insert(gapfiles::foldPathCaseInsensitive(fileName));
        if (projectHasPathOwner(projectId, root, *key)) continue;
        return *key;
    }
    throw refuse(ErrorCode::Internal, "No free file name for \"" + stem + suffix + "\" in " + (directory.empty() ? "the project folder" : directory));
}

// claimFile of project-asset.ts (CPP-2, CPP-15): pins project root and destination
// parent without following symlinks, copies durably with exclusive atomic placement,
// and syncs the destination directory before returning.
Write::ClaimedFile Write::claimFile(const Index& index, const std::string& projectId, const std::string& directory,
                                    const std::string& stem, const std::string& extension, const fs::path& source) const {
    const fs::path& root = index.folder();
    if (!directory.empty() && covers(index, directory)) {
        throw refuse(ErrorCode::Validation, "Path '" + directory + "' is in the folder of another project inside this one. Its files belong to that "
                                            "project. Open that project to use them.");
    }
    const auto rootDir = gapfiles::PinnedDir::openNoFollow(root);
    if (!rootDir) throw refuse(ErrorCode::GrantDenied, "The project folder cannot be opened safely without symlinks");
    const auto destDir = rootDir->openOrCreateRelativeDir(directory.empty() ? fs::path() : wire::pathFromUtf8(directory));
    if (!destDir) {
        throw refuse(ErrorCode::Validation, "Destination directory '" + directory + "' traverses a symlink or cannot be created safely");
    }
    std::set<std::string> taken;
    if (const auto names = destDir->listEntryNames()) {
        for (const auto& n : *names) taken.insert(gapfiles::foldPathCaseInsensitive(n));
    }
    const std::string suffix = extension.empty() ? std::string() : "." + extension;
    for (int n = 1; n <= kMaxFileSuffix; ++n) {
        const std::string fileName = (n == 1 ? stem : stem + "-" + std::to_string(n)) + suffix;
        if (taken.contains(gapfiles::foldPathCaseInsensitive(fileName))) continue;
        const auto key = workspaceKey(joinDirectory(directory, fileName));
        if (!key) throw keyRefusal(joinDirectory(directory, fileName));
        taken.insert(gapfiles::foldPathCaseInsensitive(fileName));
        if (projectHasPathOwner(projectId, root, *key)) continue;
        gapfiles::FileFacts placedFacts{};
        const gapfiles::PlaceResult placed = destDir->copyFileExclusive(source, fileName, &placedFacts);
        if (placed == gapfiles::PlaceResult::Done) return {*key, placedFacts};
        if (placed == gapfiles::PlaceResult::Exists) continue;
        if (placed == gapfiles::PlaceResult::SyncFailed) {
            (void)destDir->unlinkIfIdentityMatches(fileName, placedFacts.device, placedFacts.inode);
            throw refuse(ErrorCode::Internal, "cannot sync destination directory for " + *key);
        }
        throw refuse(ErrorCode::Internal, "cannot copy into " + *key + ": " + gapfiles::lastError());
    }
    throw refuse(ErrorCode::Internal, "No free file name for \"" + stem + suffix + "\" in " + (directory.empty() ? "the project folder" : directory));
}

// relocateProjectAssetFile: copy the file of `asset` to a free name built
// from `to` and point the asset at the copy. The old file leaves when the row
// is saved (verified by pinned handle + identity + hash).
std::optional<std::string> Write::relocate(const Index& index, Asset& asset, const SplitPath& to, Ordered& metadata, FileChanges& changes) const {
    const fs::path& root = index.folder();
    const std::string from = asset.file();
    const auto rootDir = gapfiles::PinnedDir::openNoFollow(root);
    if (!rootDir) throw refuse(ErrorCode::GrantDenied, "The project folder cannot be opened safely without symlinks");
    const std::string fromParent = parentDirectory(from);
    const std::string fromLeaf = directoryName(from);
    const auto srcParentDir = rootDir->openRelativeDir(fromParent.empty() ? fs::path() : wire::pathFromUtf8(fromParent));
    gapfiles::FileFacts srcFacts{};
    const auto srcHashes = srcParentDir ? gapnames::hashesOfEntry(*srcParentDir, fromLeaf, &srcFacts) : std::nullopt;
    if (!srcParentDir || !srcHashes || !srcFacts.regular) {
        throw refuse(ErrorCode::Internal, "The file " + from + " is not in the project folder");
    }
    const auto source = gapnames::pathUnder(root, from);
    if (!source) throw keyRefusal(from);
    const ClaimedFile claimed = claimFile(index, asset.projectId, to.directory, to.stem, to.extension, *source);
    changes.add(PinnedFileRef{root, from, srcFacts, srcHashes->full},
                PinnedFileRef{root, claimed.relPath, claimed.facts, srcHashes->full});
    asset.workspacePath = claimed.relPath;
    if (metadata.is_object() && metadata.contains("workspace_mtime")) {
        metadata["workspace_mtime"] = claimed.facts.mtimeMs;
    }
    return claimed.relPath;
}

// createProjectDirectory of project-asset-directories.ts (CPP-2: pinned no-follow creation).
std::string Write::createProjectDirectory(const Index& index, const std::string& parent, const std::string& name) const {
    if (!index.root) throw refuse(ErrorCode::Unavailable, std::string(kFolderUnreachable));
    const std::string segment = folderNameAsDirectory(name);
    if (isHiddenDirectory(segment)) throw refuse(ErrorCode::Validation, hiddenNameMessage(segment));
    const auto key = workspaceKey(joinDirectory(parent, segment));
    if (!key) throw refuse(ErrorCode::Validation, "\"" + name + "\" cannot be a folder name here");
    if (covers(index, *key)) throw refuse(ErrorCode::Validation, "\"" + *key + "\" is in the folder of another project");
    // A name in use is refused, not suffixed: the user named the folder.
    if (directoryExists(index, *key)) throw refuse(ErrorCode::Validation, "A folder or file named \"" + directoryName(*key) + "\" already exists here");
    const auto rootDir = gapfiles::PinnedDir::openNoFollow(index.folder());
    if (!rootDir || !rootDir->openOrCreateRelativeDir(wire::pathFromUtf8(*key))) {
        throw refuse(ErrorCode::Internal, "cannot create the folder " + *key + ": " + gapfiles::lastError());
    }
    return *key;
}

// moveProjectDirectory of project-asset-directories.ts: the directory moves
// in one step on disk via pinned parent handles (CPP-2), then the rows under it are rewritten.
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
    const auto rootDir = gapfiles::PinnedDir::openNoFollow(index.folder());
    if (!rootDir) throw refuse(ErrorCode::GrantDenied, "The project folder cannot be opened safely without symlinks");
    const std::string srcParentRel = parentDirectory(from);
    const std::string srcLeaf = directoryName(from);
    const std::string dstParentRel = parentDirectory(*target);
    const std::string dstLeaf = directoryName(*target);
    const auto srcParentDir = rootDir->openRelativeDir(srcParentRel.empty() ? fs::path() : wire::pathFromUtf8(srcParentRel));
    const bool onDisk = srcParentDir && srcParentDir->openChildDir(srcLeaf).has_value();
    std::optional<gapfiles::PinnedDir> dstParentDir;
    if (onDisk) {
        if (holdsReserved(index, from)) {
            throw refuse(ErrorCode::Validation, "\"" + directoryName(from) + "\" holds the folder of another project and cannot be renamed or moved");
        }
        dstParentDir = rootDir->openOrCreateRelativeDir(dstParentRel.empty() ? fs::path() : wire::pathFromUtf8(dstParentRel));
        if (!dstParentDir || !dstParentDir->renameSubdirFromPinned(*srcParentDir, srcLeaf, dstLeaf)) {
            throw refuse(ErrorCode::Internal, "cannot move the folder " + from + ": " + gapfiles::lastError());
        }
    }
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
        if (onDisk && srcParentDir && dstParentDir) {
            (void)srcParentDir->renameSubdirFromPinned(*dstParentDir, dstLeaf, srcLeaf);
        }
        throw;
    }
    for (const Asset& asset : moved) event(asset, wire::Change::Updated, now);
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

// CPP-32: prepare file deletion before committing SQLite rows, then delete rows
// transactionally FIRST and remove project & derived files strictly AFTER commit.
std::optional<Write::PendingFileDeletion> Write::prepareAssetFileDeletion(const Asset& asset) const {
    if (!asset.hasProjectFile()) return std::nullopt;
    Index index;
    index.projectId = asset.projectId;
    index.root = projectRoot(asset.projectId);
    if (!index.root) throw refuse(ErrorCode::Unavailable, std::string(kFolderUnreachable));
    index.declared = declaredNested(*index.root);
    if (holds(index, asset.file())) return std::nullopt;
    if (!gapnames::pathUnder(index.folder(), asset.file())) return std::nullopt;
    return PendingFileDeletion{index.folder(), asset.file()};
}

bool Write::deleteAssetRowInTx(const Asset& asset, std::unordered_set<std::string>* removedBlobHashesOut) {
    bool prunedUndo = false;
    if (tableExists(m_db, "text_document_versions")) {
        execute(m_db, "DELETE FROM text_document_versions WHERE asset_id = ?", {asset.id}, "the versions");
    }
    for (const char* histTable : {"document_undo_entries", "document_revision_deltas", "document_mutations"}) {
        if (tableExists(m_db, histTable)) {
            if (removedBlobHashesOut != nullptr && std::string_view(histTable) == "document_undo_entries") {
                Statement q(m_db, "SELECT kind, payload_format, forward_payload, inverse_payload "
                                  "FROM document_undo_entries "
                                  "WHERE kind IN ('model3d', 'text-document') AND document_id = ?");
                q.text(asset.id);
                while (q.row()) {
                    const Row r = q.all();
                    documentlive::collectUndoRowBlobHashes(savesql::textOf(r, "kind"),
                                                           savesql::textOf(r, "payload_format"),
                                                           savesql::textOf(r, "forward_payload"),
                                                           savesql::textOf(r, "inverse_payload"),
                                                           nullptr, *removedBlobHashesOut);
                }
                store::requireOk(m_db, q, "asset undo blob hash scan");
            }
            execute(m_db,
                    std::string("DELETE FROM ") + histTable +
                        " WHERE kind IN ('model3d', 'text-document') AND document_id = ?",
                    {asset.id}, std::string("the self-owned ") + histTable + " rows");
            if (std::string_view(histTable) == "document_undo_entries" && sqlite3_changes(m_db) > 0) {
                prunedUndo = true;
            }
        }
    }
    execute(m_db, "DELETE FROM nodetool_assets WHERE id = ? AND user_id = ?", {asset.id, m_userId}, "the delete of the asset");
    return prunedUndo;
}

void Write::emitUndoHistoryInvalidations(const std::vector<UndoReferenceHit>& undoHits) {
    if (undoHits.empty() || !tableExists(m_db, "document_undo_entries")) return;
    const auto tableForKind = [](std::string_view kind) -> const char* {
        if (kind == "workflow") return "nodetool_workflows";
        if (kind == "timeline") return "timeline_sequences";
        if (kind == "script") return "scripts";
        if (kind == "storyboard") return "storyboards";
        if (kind == "image_document" || kind == "sketch") return "image_documents";
        if (kind == "application") return "applications";
        if (kind == "jsscript") return "js_scripts";
        if (kind == "game") return "games";
        if (kind == "model3d" || kind == "text-document") return "nodetool_assets";
        return nullptr;
    };
    for (const auto& hit : undoHits) {
        wire::ChangeEvent ev;
        ev.kind = hit.kind;
        ev.id = hit.documentId;
        ev.change = wire::Change::Updated;
        ev.ownerId = m_userId;
        ev.deltaOmitted = true;
        ev.history = documentlive::queryHistorySummary(m_db, hit.kind, hit.documentId);
        if (const char* table = tableForKind(hit.kind); table != nullptr && tableExists(m_db, table)) {
            Statement q(m_db, std::string("SELECT project_id FROM ") + table + " WHERE id = ? LIMIT 1");
            if (q.text(hit.documentId).row()) {
                ev.projectId = store::answeredProject(m_userId, savesql::textOf(q.all(), "project_id"));
            }
        }
        m_out.events.push_back(std::move(ev));
    }
}

void Write::collectUndoHitProjects(const std::vector<UndoReferenceHit>& undoHits, std::set<std::string>& gcProjects) const {
    const auto tableForKind = [](std::string_view kind) -> const char* {
        if (kind == "workflow") return "nodetool_workflows";
        if (kind == "timeline") return "timeline_sequences";
        if (kind == "script") return "scripts";
        if (kind == "storyboard") return "storyboards";
        if (kind == "image_document" || kind == "sketch") return "image_documents";
        if (kind == "application") return "applications";
        if (kind == "jsscript") return "js_scripts";
        if (kind == "game") return "games";
        if (kind == "model3d" || kind == "text-document") return "nodetool_assets";
        return nullptr;
    };
    for (const auto& hit : undoHits) {
        const char* table = tableForKind(hit.kind);
        if (table == nullptr || !tableExists(m_db, table)) continue;
        Statement q(m_db, std::string("SELECT project_id FROM ") + table + " WHERE id = ? LIMIT 1");
        if (q.text(hit.documentId).row()) {
            const std::string proj = savesql::textOf(q.all(), "project_id");
            gcProjects.insert(store::answeredProject(m_userId, proj));
        }
    }
}

void Write::cleanupDeletedAssetFiles(const Asset& asset, const std::optional<PendingFileDeletion>& fileDeletion) const {
    if (fileDeletion) {
        if (const auto rootDir = gapfiles::PinnedDir::openNoFollow(fileDeletion->root)) {
            (void)rootDir->unlinkRelativeNoFollow(wire::pathFromUtf8(fileDeletion->relPath));
        }
    }
    if (!asset.isFolder()) deleteDerivedFiles(asset, !asset.isExternal());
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

// removeEmptyProjectDirectory (CARBON-ASSET-CPP-3): walks strictly through pinned no-follow
// directory handles so symlinked ancestors or child symlinks can never escape the project root.
// Any non-directory entry keeps the directory intact; `.nodetool` and nested child projects stay.
void Write::removeEmptyDirectory(const Index& index, const std::string& path) const {
    if (path.empty() || !index.root || covers(index, path)) return;
    const auto rootDir = gapfiles::PinnedDir::openNoFollow(index.folder());
    if (!rootDir) return;
    const std::string parentRel = parentDirectory(path);
    const std::string leafName = directoryName(path);
    const auto startParent = rootDir->openRelativeDir(parentRel.empty() ? fs::path() : wire::pathFromUtf8(parentRel));
    if (!startParent) return;
    auto startDir = startParent->openChildDir(leafName);
    if (!startDir) return;

    struct DirNode {
        gapfiles::PinnedDir parent;
        std::string name;
        std::string relKey;
    };
    struct WalkFrame {
        gapfiles::PinnedDir dir;
        std::string relKey;
    };
    std::vector<DirNode> removalOrder;
    std::vector<WalkFrame> stack;
    stack.push_back(WalkFrame{std::move(*startDir), path});
    startDir.reset();
    while (!stack.empty()) {
        WalkFrame cur = std::move(stack.back());
        stack.pop_back();
        const auto entries = cur.dir.listEntryNames();
        if (!entries) return;
        for (const std::string& entryName : *entries) {
            const auto st = cur.dir.statEntry(entryName);
            if (st.status != gapfiles::FileFactsStatus::Ok) return;
            auto childDir = cur.dir.openChildDir(entryName);
            if (!childDir) {
                // Any non-directory or symlink inside the tree keeps the directory.
                return;
            }
            const std::string childKey = joinDirectory(cur.relKey, entryName);
            const bool isNestedChild = index.declared.contains(gapnames::lower(childKey)) ||
                                       childDir->statEntry(".nodetool").status == gapfiles::FileFactsStatus::Ok;
            if (gapnames::lower(entryName) == ".nodetool" || isNestedChild) {
                continue;
            }
            auto parentDup = cur.dir.duplicate();
            if (!parentDup) return;
            removalOrder.push_back(DirNode{std::move(*parentDup), entryName, childKey});
            stack.push_back(WalkFrame{std::move(*childDir), childKey});
        }
    }
    // Deepest first. A directory that still holds a kept one is not empty and stays.
    // CARBON-ASSET-R3-CPP-2: close each DirNode::parent handle immediately after removing
    // its child and clear removalOrder before removing leafName so no open no-FILE_SHARE_DELETE
    // PinnedDir handle on Windows blocks RemoveDirectoryW with ERROR_SHARING_VIOLATION.
    std::sort(removalOrder.begin(), removalOrder.end(), [](const DirNode& a, const DirNode& b) {
        return std::count(a.relKey.begin(), a.relKey.end(), '/') >
               std::count(b.relKey.begin(), b.relKey.end(), '/');
    });
    for (DirNode& node : removalOrder) {
        (void)node.parent.removeEmptyChildDir(node.name);
        node = DirNode{};
    }
    removalOrder.clear();
    (void)startParent->removeEmptyChildDir(leafName);
}

// deleteProjectDirectory of the router: every asset under the directory with
// its file, the folder rows that spell it, and the directory when nothing is
// left in it.
std::vector<std::string> Write::deleteProjectDirectory(const DirectoryRef& ref, bool clearUndoReferences,
                                                       std::set<std::string>& gcProjects,
                                                       std::unordered_set<std::string>& gcHashes) {
    const Index index = loadIndex(ref.projectId);
    std::vector<const Asset*> tree;
    for (const Asset& asset : index.assets) {
        if (isWithinDirectory(directoryOf(index, asset), ref.path)) tree.push_back(&asset);
    }
    AssetReferenceCheck::Ids ids;
    std::vector<std::pair<const Asset*, std::optional<PendingFileDeletion>>> prepared;
    prepared.reserve(tree.size());
    for (const Asset* asset : tree) {
        refuseSystem(*asset);
        prepared.emplace_back(asset, prepareAssetFileDeletion(*asset));
        ids.insert(asset->id);
    }
    std::vector<const Asset*> foldersToDelete;
    for (const auto& [row, path] : index.folderRows) {
        if (isWithinDirectory(path, ref.path)) {
            refuseSystem(row);
            ids.insert(row.id);
            foldersToDelete.push_back(&row);
        }
    }
    const auto undoHits = requireAssetsUnreferenced(m_db, m_userId, ids, clearUndoReferences);

    // CPP-32: commit SQLite deletions atomically FIRST; unlink files only after commit.
    std::vector<std::string> deleted;
    bool prunedAnyUndo = false;
    {
        savesql::Transaction transaction(m_db);
        if (!transaction.open()) throw refuse(ErrorCode::Busy, "the database is busy");
        if (clearUndoReferences && !undoHits.empty()) {
            collectUndoHitProjects(undoHits, gcProjects);
            pruneDocumentUndoReferences(m_db, m_userId, undoHits, &gcHashes);
            prunedAnyUndo = true;
        }
        for (const auto& [asset, _] : prepared) {
            if (deleteAssetRowInTx(*asset, &gcHashes)) {
                prunedAnyUndo = true;
                gcProjects.insert(store::answeredProject(m_userId, asset->projectId));
            }
            deleted.push_back(asset->id);
        }
        for (const Asset* row : foldersToDelete) {
            execute(m_db, "DELETE FROM nodetool_assets WHERE id = ? AND user_id = ?", {row->id, m_userId}, "the delete of a folder row");
            deleted.push_back(row->id);
        }
        if (!transaction.commit()) throw refuse(ErrorCode::Internal, "the directory deletion was not committed");
    }
    if (prunedAnyUndo) {
        gcProjects.insert(store::answeredProject(m_userId, ref.projectId));
    }
    for (const auto& [asset, fileDel] : prepared) {
        cleanupDeletedAssetFiles(*asset, fileDel);
        event(*asset, wire::Change::Deleted, {});
    }
    for (const Asset* row : foldersToDelete) {
        event(*row, wire::Change::Deleted, {});
    }
    if (clearUndoReferences && !undoHits.empty()) {
        emitUndoHistoryInvalidations(undoHits);
    }
    removeEmptyDirectory(index, ref.path);
    bool stillExists = false;
    if (index.root) {
        if (const auto rootDir = gapfiles::PinnedDir::openNoFollow(index.folder())) {
            const std::string parentRel = parentDirectory(ref.path);
            const std::string leafName = directoryName(ref.path);
            if (const auto pDir = rootDir->openRelativeDir(parentRel.empty() ? fs::path() : wire::pathFromUtf8(parentRel))) {
                stillExists = (pDir->statEntry(leafName).status == gapfiles::FileFactsStatus::Ok);
            }
        }
    }
    if (!stillExists) {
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

// normalizeSearchTags of @nodetool-ai/protocol: Unicode trimmed & lowercase, no empties, deduplicated in order (CPP-31).
Ordered normalizeTagsArray(const Json& rawTags) {
    if (!rawTags.is_array()) throw refuse(ErrorCode::Validation, "tags must be an array of strings");
    Ordered out = Ordered::array();
    std::set<std::string> seen;
    for (const auto& entry : rawTags) {
        if (!entry.is_string()) throw refuse(ErrorCode::Validation, "tags must be an array of strings");
        const std::string normalized = gapnames::normalizeTag(entry.get_ref<const std::string&>());
        if (!normalized.empty() && seen.insert(normalized).second) out.push_back(normalized);
    }
    return out;
}

// assets.update of the router with name, parent_id (string or null), favorite, metadata, tags,
// timelineId, sketchDocumentId, contentType, size, and duration.
GapOutcome Write::update() {
    const auto id = optionalString("id");
    if (!id || id->empty()) throw refuse(ErrorCode::Validation, "assets.updateMetadata needs an id");
    const auto name = optionalString("name");
    bool withParentId = false;
    std::optional<std::string> parentId;
    if (const auto it = m_params.find("parentId"); it != m_params.end()) {
        withParentId = true;
        if (it->is_null()) {
            parentId = std::nullopt;
        } else if (it->is_string()) {
            parentId = it->get<std::string>();
        } else {
            throw refuse(ErrorCode::Validation, "parentId must be a string or null");
        }
    }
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
    if (!name && !withParentId && !favorite && !withMetadata && !withTags &&
        !withTimelineId && !withSketchDocumentId && !contentType && !withSize && !withDuration) {
        throw refuse(ErrorCode::Validation, "assets.updateMetadata needs at least one field to update");
    }

    // Lock ordering (Q5 / CPP-7): acquire FolderLock via lock-and-reverify loop BEFORE opening SQLite tx.
    gapnames::FolderLockSet folderLocks;
    if (name || withParentId) {
        folderLocks = acquireMatchingLocks([&]() -> std::set<std::string> {
            const auto cur = findAsset(m_db, m_userId, *id);
            if (cur && cur->hasProjectFile()) return {cur->projectId};
            return {};
        });
    }

    savesql::Transaction transaction(m_db);
    if (!transaction.open()) throw refuse(ErrorCode::Busy, "the database is busy");
    Asset asset = requireAsset(*id);
    const std::string originalProjectId = asset.projectId;
    const std::string originalUpdatedAt = asset.updatedAt;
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
            // CARBON-ASSET-CPP-7: strip all 12 server-owned keys (including workspace_move_target)
            // before restoring external server keys from `current`.
            Ordered cleaned = gapnames::stripServerOwnedKeys(ordered);
            for (const char* key : {"external_size", "external_mtime", "collect_path"}) {
                if (current.is_object() && current.contains(key)) cleaned[key] = current[key];
            }
            metadata = std::move(cleaned);
        } else {
            metadata = gapnames::keepOwned(ordered, current, asset.hasProjectFile());
        }
    }
    if (withTags) {
        if (!metadata.is_object()) metadata = Ordered::object();
        metadata["tags"] = std::move(normalizedTags);
    }

    std::optional<std::string> targetDirectory;
    if (name) asset.name = *name;
    if (withParentId) {
        if (!parentId || parentId->empty()) {
            if (listsByDirectory(asset.projectId)) {
                targetDirectory = std::string();
                asset.parentId = m_userId;
            } else {
                asset.parentId = std::nullopt;
            }
        } else {
            if (listsByDirectory(asset.projectId)) targetDirectory = directoryOfNewParent(asset.projectId, *parentId);
            if (!targetDirectory) asset.parentId = resolveValidParent(asset, *parentId);
            else if (!asset.hasProjectFile()) asset.parentId = directoryFolderId(m_userId, asset.projectId, *targetDirectory);
            else asset.parentId = parseDirectoryId(*parentId) ? m_userId : resolveValidParent(asset, *parentId);
        }
    }
    if (favorite) asset.favorite = *favorite;
    if (withTimelineId) asset.timelineId = timelineId;
    if (withSketchDocumentId) asset.sketchDocumentId = sketchDocumentId;
    if (withSize && !asset.hasProjectFile() && !asset.isExternal()) asset.size = sizeValue;
    if (withDuration) asset.duration = durationValue;

    FileChanges changes;
    if (asset.hasProjectFile() && (targetDirectory || name)) {
        Index index;
        index.projectId = asset.projectId;
        index.root = projectRoot(asset.projectId);
        if (!index.root) throw refuse(ErrorCode::Unavailable, std::string(kFolderUnreachable));
        index.declared = declaredNested(index.folder());
        const bool ownFile = !holds(index, asset.file());
        if (ownFile && targetDirectory) {
            const auto target = targetDirectory->empty() ? std::optional<std::string>(std::string()) : workspaceKey(*targetDirectory);
            if (!target) throw keyRefusal(*targetDirectory);
            const SplitPath at = splitPath(asset.file());
            if (*target != at.directory) (void)relocate(index, asset, {*target, at.stem, at.extension}, metadata, changes);
        }
        if (ownFile && name) {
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
            "WHERE id = ? AND user_id = ? AND project_id = ? AND COALESCE(updated_at, '') = ?",
            {asset.name, asset.parentId ? savesql::Cell(*asset.parentId) : savesql::Cell(nullptr), std::int64_t{asset.favorite ? 1 : 0},
             storedMetadata ? savesql::Cell(*storedMetadata) : savesql::Cell(nullptr),
             asset.workspacePath ? savesql::Cell(asset.file()) : savesql::Cell(nullptr),
             asset.contentType,
             asset.size ? savesql::Cell(*asset.size) : savesql::Cell(nullptr),
             asset.duration ? savesql::Cell(*asset.duration) : savesql::Cell(nullptr),
             asset.timelineId ? savesql::Cell(*asset.timelineId) : savesql::Cell(nullptr),
             asset.sketchDocumentId ? savesql::Cell(*asset.sketchDocumentId) : savesql::Cell(nullptr),
             updatedAt, asset.id, m_userId, originalProjectId, originalUpdatedAt},
            "the asset row");
    if (sqlite3_changes(m_db) == 0) throw refuse(ErrorCode::Conflict, "Asset changed. Reload it and try again.");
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
    bool clearUndoReferences = false;
    if (const auto clearIt = m_params.find("clearUndoReferences"); clearIt != m_params.end() && !clearIt->is_null()) {
        if (!clearIt->is_boolean()) throw refuse(ErrorCode::Validation, "clearUndoReferences must be a boolean");
        clearUndoReferences = clearIt->get<bool>();
    }
    std::vector<std::string> deleted;
    std::set<std::string> gcProjects;
    std::unordered_set<std::string> gcHashes;
    if (const auto ref = parseDirectoryId(*id)) {
        if (!ownsProject(m_db, m_userId, ref->projectId)) throw refuse(ErrorCode::NotFound, "Folder not found");
        requireScope(ref->projectId, "Folder");
        const auto folderLocks = lockProjects({ref->projectId});
        deleted = deleteProjectDirectory(*ref, clearUndoReferences, gcProjects, gcHashes);
        deleted.push_back(*id);
    } else {
        // CPP-7: acquire & reverify folder locks covering the live asset / folder tree membership.
        const auto folderLocks = acquireMatchingLocks([&]() -> std::set<std::string> {
            const Asset cur = requireAsset(*id);
            if (cur.isFolder() && listsByDirectory(cur.projectId)) return {cur.projectId};
            if (cur.isFolder()) {
                std::set<std::string> visited;
                std::vector<Asset> tree;
                collectFolderTree(cur, visited, tree);
                std::set<std::string> projs;
                for (const auto& member : tree) {
                    if (member.hasProjectFile()) projs.insert(member.projectId);
                }
                return projs;
            }
            if (cur.hasProjectFile()) return {cur.projectId};
            return {};
        });
        const Asset asset = requireAsset(*id);
        refuseSystem(asset);
        if (asset.isFolder() && listsByDirectory(asset.projectId)) {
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
            deleted = deleteProjectDirectory({asset.projectId, pathOfFolder(index, asset.id, seen)}, clearUndoReferences, gcProjects, gcHashes);
        } else if (asset.isFolder()) {
            std::set<std::string> visited;
            std::vector<Asset> tree;
            collectFolderTree(asset, visited, tree);
            AssetReferenceCheck::Ids ids;
            std::vector<std::pair<Asset, std::optional<PendingFileDeletion>>> prepared;
            prepared.reserve(tree.size());
            for (const auto& member : tree) {
                requireDeletable(member);
                ids.insert(member.id);
                prepared.emplace_back(member, member.isFolder() ? std::nullopt : prepareAssetFileDeletion(member));
            }
            const auto undoHits = requireAssetsUnreferenced(m_db, m_userId, ids, clearUndoReferences);
            {
                savesql::Transaction transaction(m_db);
                if (!transaction.open()) throw refuse(ErrorCode::Busy, "the database is busy");
                if (clearUndoReferences && !undoHits.empty()) {
                    collectUndoHitProjects(undoHits, gcProjects);
                    pruneDocumentUndoReferences(m_db, m_userId, undoHits, &gcHashes);
                }
                for (const auto& [member, _] : prepared) {
                    if (member.isFolder()) {
                        execute(m_db, "DELETE FROM nodetool_assets WHERE id = ? AND user_id = ?", {member.id, m_userId},
                                "the delete of the folder");
                    } else {
                        if (deleteAssetRowInTx(member, &gcHashes)) {
                            gcProjects.insert(store::answeredProject(m_userId, member.projectId));
                        }
                    }
                    deleted.push_back(member.id);
                }
                if (!transaction.commit()) throw refuse(ErrorCode::Internal, "the folder deletion was not committed");
            }
            for (const auto& [member, fileDel] : prepared) {
                if (!member.isFolder()) cleanupDeletedAssetFiles(member, fileDel);
                event(member, wire::Change::Deleted, {});
            }
            if (clearUndoReferences && !undoHits.empty()) {
                emitUndoHistoryInvalidations(undoHits);
            }
        } else {
            const auto fileDel = prepareAssetFileDeletion(asset);
            const auto undoHits = requireAssetsUnreferenced(m_db, m_userId, {asset.id}, clearUndoReferences);
            {
                savesql::Transaction transaction(m_db);
                if (!transaction.open()) throw refuse(ErrorCode::Busy, "the database is busy");
                if (clearUndoReferences && !undoHits.empty()) {
                    collectUndoHitProjects(undoHits, gcProjects);
                    pruneDocumentUndoReferences(m_db, m_userId, undoHits, &gcHashes);
                }
                if (deleteAssetRowInTx(asset, &gcHashes)) {
                    gcProjects.insert(store::answeredProject(m_userId, asset.projectId));
                }
                if (!transaction.commit()) throw refuse(ErrorCode::Internal, "the asset deletion was not committed");
            }
            cleanupDeletedAssetFiles(asset, fileDel);
            event(asset, wire::Change::Deleted, {});
            if (clearUndoReferences && !undoHits.empty()) {
                emitUndoHistoryInvalidations(undoHits);
            }
            deleted.push_back(asset.id);
        }
    }
    if (!gcProjects.empty() && !gcHashes.empty()) {
        (void)documentlive::sweepUnreferencedUndoBlobsForProjects(m_db, m_database, m_userId, gcProjects, {}, gcHashes);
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

    // CPP-7: lock-and-reverify loop for relink.
    const auto folderLocks = acquireMatchingLocks([&]() -> std::set<std::string> {
        const Asset cur = requireAsset(*id);
        return cur.hasProjectFile() ? std::set<std::string>{cur.projectId} : std::set<std::string>{};
    });
    Asset asset = requireAsset(*id);
    refuseSystem(asset);
    Ordered metadata = metadataOf(asset.metadata);
    std::int64_t size = 0;
    const std::string updatedAt = store::nowIso();
    FileChanges copies;
    if (asset.hasProjectFile()) {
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

        Index index;
        index.projectId = asset.projectId;
        index.root = projectRoot(asset.projectId);
        if (!index.root) throw refuse(ErrorCode::Unavailable, std::string(kFolderUnreachable));
        index.declared = declaredNested(index.folder());
        std::string to;
        const auto rootDir = gapfiles::PinnedDir::openNoFollow(index.folder());
        if (!rootDir) throw refuse(ErrorCode::GrantDenied, "The project folder cannot be opened safely without symlinks");
        gapfiles::FileFacts placedFacts{};
        std::optional<gapnames::Hashes> placedHashes;
        if (inFolder) {
            const auto key = workspaceKey(*inFolder);
            if (!key) throw keyRefusal(*inFolder);
            to = *key;
            if (holds(index, to)) throw refuse(ErrorCode::Validation, "The file " + to + " is in the folder of another project");
            // CARBON-ASSET-CPP-3: walk parent segments via PinnedDir no-follow and require a regular leaf file.
            const std::string targetParentRel = parentDirectory(to);
            const std::string targetLeaf = directoryName(to);
            const auto targetParent =
                rootDir->openRelativeDir(targetParentRel.empty() ? fs::path() : wire::pathFromUtf8(targetParentRel));
            if (!targetParent) throw refuse(ErrorCode::Validation, "No file at " + to + " in the project folder");
            const auto st = targetParent->statEntry(targetLeaf);
            if (st.status != gapfiles::FileFactsStatus::Ok || !st.facts.regular) {
                throw refuse(ErrorCode::Validation, "No file at " + to + " in the project folder");
            }
            if (projectHasPathOwner(asset.projectId, index.folder(), to, asset.id)) {
                throw refuse(ErrorCode::Validation, "The file " + to + " already belongs to another asset");
            }
            placedHashes = gapnames::hashesOfEntry(*targetParent, targetLeaf, &placedFacts);
        } else {
            const std::string directory = holds(index, asset.file()) ? std::string(kImportedDir) : splitPath(asset.file()).directory;
            const std::string fileName = baseName(wire::pathUtf8(outside->path));
            const SplitPath named = splitPath(fileName);
            const auto sameName = workspaceKey(joinDirectory(directory, fileName));
            bool placedOwnName = false;
            gapfiles::FileFacts copiedFacts{};
            if (sameName && *sameName == asset.file()) {
                if (const auto destDir = rootDir->openOrCreateRelativeDir(directory.empty() ? fs::path() : wire::pathFromUtf8(directory))) {
                    const gapfiles::PlaceResult res = destDir->copyFileExclusive(outside->path, fileName, &copiedFacts);
                    if (res == gapfiles::PlaceResult::Done) {
                        to = *sameName;
                        placedOwnName = true;
                    } else if (res == gapfiles::PlaceResult::SyncFailed) {
                        (void)destDir->unlinkIfIdentityMatches(fileName, copiedFacts.device, copiedFacts.inode);
                        throw refuse(ErrorCode::Internal, "cannot sync destination directory for " + *sameName);
                    }
                }
            }
            if (!placedOwnName) {
                const ClaimedFile claimed = claimFile(index, asset.projectId, directory, named.stem, named.extension, outside->path);
                to = claimed.relPath;
                copiedFacts = claimed.facts;
            }
            // Only a copy this call made is removed when the row is not saved. The old file always stays.
            copies.add(std::nullopt, PinnedFileRef{index.folder(), to, copiedFacts, {}});
            const std::string targetParentRel = parentDirectory(to);
            const std::string targetLeaf = directoryName(to);
            if (const auto targetParent =
                    rootDir->openRelativeDir(targetParentRel.empty() ? fs::path() : wire::pathFromUtf8(targetParentRel))) {
                placedHashes = gapnames::hashesOfEntry(*targetParent, targetLeaf, &placedFacts);
            }
        }
        if (!placedHashes || !placedFacts.regular) throw refuse(ErrorCode::Internal, "cannot read the file " + to);
        asset.workspacePath = to;
        size = static_cast<std::int64_t>(placedFacts.size);
        metadata = gapnames::withFingerprint(metadata, placedFacts, placedHashes->partial);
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
        // CPP-18: strip server-owned reservation/fingerprint keys (including collect_path) from incoming metadata.
        metadata = gapnames::stripServerOwnedKeys(Ordered::parse(it->dump(), nullptr, false));
    }

    const std::string answeredTarget = store::answeredProject(m_userId, projectId);
    for (const Asset& existing :
         selectAssets(m_db, "SELECT * FROM nodetool_assets WHERE user_id = ? AND external_path = ?", {m_userId, resolvedPath})) {
        if (existing.projectId != projectId && store::answeredProject(m_userId, existing.projectId) != answeredTarget) continue;
        const Ordered meta = metadataOf(existing.metadata);
        if (!meta.is_object()) continue;
        const auto szIt = meta.find("external_size");
        const auto mtIt = meta.find("external_mtime");
        if (szIt == meta.end() || mtIt == meta.end() || !mtIt->is_number()) continue;
        // CPP-30: UB-free checked conversion for recorded external_size.
        const auto recSize = gapnames::parseNonNegativeUint64(*szIt);
        const double recMtime = mtIt->get<double>();
        if (recSize && *recSize == file.facts.size &&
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

// CPP-9: iterative bounded worklist collecting all projects reachable from `rootAssetId`
// via entity marker references so FolderLocks can be acquired upfront in sorted order.
void Write::collectCopyProjectsIterative(const std::string& rootAssetId, std::set<std::string>& projects) const {
    std::set<std::string> visited;
    std::vector<std::pair<std::string, std::size_t>> stack;
    stack.emplace_back(rootAssetId, 0U);
    while (!stack.empty()) {
        auto [curId, depth] = std::move(stack.back());
        stack.pop_back();
        if (depth > kMaxCopyDepth || visited.size() >= kMaxCopyNodes) continue;
        const auto found = findAsset(m_db, m_userId, curId);
        if (!found || !visited.insert(found->id).second) continue;
        projects.insert(found->projectId);
        const Ordered meta = metadataOf(found->metadata);
        if (!meta.is_object()) continue;
        const auto markerIt = meta.find("nodetool_entity");
        if (markerIt == meta.end() || !markerIt->is_object()) continue;
        if (const auto refIt = markerIt->find("reference_asset_id"); refIt != markerIt->end() && refIt->is_string()) {
            const std::string ref = trimmed(refIt->get<std::string>());
            if (!ref.empty()) stack.emplace_back(ref, depth + 1U);
        }
        if (const auto loraIt = markerIt->find("lora"); loraIt != markerIt->end() && loraIt->is_object()) {
            if (const auto loraAsset = loraIt->find("asset_id"); loraAsset != loraIt->end() && loraAsset->is_string()) {
                const std::string ref = loraAsset->get<std::string>();
                if (!ref.empty()) stack.emplace_back(ref, depth + 1U);
            }
        }
    }
}

std::optional<fs::path> Write::locateSourceBytes(const Asset& source) const {
    if (source.hasProjectFile()) {
        if (const auto folder = store::folderOf(m_db, m_userId, source.projectId)) {
            Index srcIndex;
            srcIndex.projectId = folder->projectId;
            srcIndex.root = folder->folder;
            srcIndex.declared = declaredNested(srcIndex.folder());
            // CPP-6 / CARBON-ASSET-CPP-9: refuse reading files belonging to a nested child project
            // both lexically and after canonical/symlink resolution.
            if (holds(srcIndex, source.file())) {
                throw refuse(ErrorCode::Validation,
                             "The file " + source.file() + " is in the folder of another project");
            }
            if (const auto stored = gapnames::pathUnder(folder->folder, source.file())) {
                std::error_code canEc;
                const fs::path canon = fs::canonical(*stored, canEc);
                if (!canEc) {
                    const fs::path canonRel = canon.lexically_relative(folder->folder);
                    if (!canonRel.empty() && canonRel != "." && *canonRel.begin() != ".." &&
                        covers(srcIndex, wire::pathUtf8(canonRel.generic_string()))) {
                        throw refuse(ErrorCode::Validation,
                                     "The file " + source.file() + " is in the folder of another project");
                    }
                }
                if (auto real = gapnames::fileInside(folder->folder, *stored)) {
                    const fs::path realRel = real->lexically_relative(folder->folder);
                    if (realRel.empty() || realRel == "." || *realRel.begin() == ".." ||
                        covers(srcIndex, wire::pathUtf8(realRel.generic_string()))) {
                        throw refuse(ErrorCode::Validation,
                                     "The file " + source.file() + " is in the folder of another project");
                    }
                    return real;
                }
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

// assets.copyToProject (CPP-6, CPP-7, CPP-9, CPP-16): iterative bounded entity copy
// with durable copy_project journal, PinnedDir placement, and a single fast SQLite transaction.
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

    // CPP-7: acquire & reverify sorted FolderLocks covering destination + all transitively referenced projects.
    const auto folderLocks = acquireMatchingLocks([&]() -> std::set<std::string> {
        std::set<std::string> projs{destFolder->projectId};
        collectCopyProjectsIterative(*assetId, projs);
        return projs;
    });

    Index destIndex;
    destIndex.projectId = destFolder->projectId;
    destIndex.root = destFolder->folder;
    destIndex.declared = declaredNested(destIndex.folder());

    // Phase 1 (outside SQLite write transaction): iterative post-order DFS with ONE active-path set
    // and ONE completed map, bounded by kMaxCopyDepth and kMaxCopyNodes (CPP-9).
    struct CopyNodePlan {
        Asset source;
        fs::path sourceFile;
        std::string fullHash;
        std::string partialHash;
        Ordered cleanedMeta;
        std::string refDepId;
        std::string loraDepId;
        std::string newId;
        std::string claimedRel;
        gapfiles::FileFacts placedFacts{};
    };
    struct ResolvedNode {
        std::string targetId;
        bool copied = false;
    };
    struct Frame {
        std::string requestedId;
        std::string canonicalId;
        std::size_t depth = 0;
        bool expanded = false;
        Asset loaded;
        fs::path sourceFile;
        std::string fullHash;
        std::string partialHash;
        Ordered cleanedMeta;
        std::string refDepId;
        std::string loraDepId;
    };

    std::set<std::string> visiting;
    std::map<std::string, ResolvedNode> completed;
    std::vector<CopyNodePlan> copyOrder;
    std::vector<Frame> stack;
    stack.push_back(Frame{*assetId, {}, 0U, false, {}, {}, {}, {}, {}, {}, {}});
    std::string rootCanonicalId;

    while (!stack.empty()) {
        Frame& frame = stack.back();
        if (!frame.expanded) {
            if (frame.depth > kMaxCopyDepth) {
                throw refuse(ErrorCode::Validation, "Asset reference chain exceeds maximum copy depth");
            }
            const Asset source = requireAsset(frame.requestedId);
            frame.canonicalId = source.id;
            if (rootCanonicalId.empty()) rootCanonicalId = source.id;

            if (completed.contains(source.id)) {
                stack.pop_back();
                continue;
            }
            if (visiting.contains(source.id)) {
                throw refuse(ErrorCode::Validation, "Asset " + source.id + " references itself");
            }
            if (completed.size() + visiting.size() >= kMaxCopyNodes) {
                throw refuse(ErrorCode::Validation, "Asset reference graph exceeds maximum copy size");
            }

            // Already belongs to destination project (including Personal alias resolution).
            if (source.projectId == destIndex.projectId) {
                completed.emplace(source.id, ResolvedNode{source.id, false});
                stack.pop_back();
                continue;
            }
            if (const auto srcFolder = store::folderOf(m_db, m_userId, source.projectId);
                srcFolder && srcFolder->projectId == destIndex.projectId) {
                completed.emplace(source.id, ResolvedNode{source.id, false});
                stack.pop_back();
                continue;
            }
            if (source.isFolder()) {
                throw refuse(ErrorCode::Validation,
                             (source.name.empty() ? source.id : source.name) + " is a folder; only files can be copied into a project");
            }

            const auto sourceFile = locateSourceBytes(source);
            const auto sourceFacts = sourceFile ? gapfiles::factsOf(*sourceFile) : std::nullopt;
            const auto sourceHashes =
                (sourceFacts && sourceFacts->regular) ? gapnames::hashesOf(*sourceFile, sourceFacts->size) : std::nullopt;
            if (!sourceFile || !sourceFacts || !sourceHashes) {
                throw refuse(ErrorCode::Validation,
                             (source.name.empty() ? source.id : source.name) + " has no stored media to copy");
            }

            // Deduplicate against an earlier copy of the same unchanged source in the destination project.
            std::optional<std::string> dedupId;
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
                        hashIt != meta.end() && hashIt->is_string() && hashIt->get_ref<const std::string&>() == sourceHashes->partial) {
                        dedupId = savesql::textOf(row, "id");
                        break;
                    }
                }
                store::requireOk(m_db, q, "copy deduplication lookup");
            }
            if (dedupId) {
                completed.emplace(source.id, ResolvedNode{*dedupId, false});
                stack.pop_back();
                continue;
            }

            Ordered cleanedMeta = gapnames::stripServerOwnedKeys(metadataOf(source.metadata));
            std::string refDep;
            std::string loraDep;
            if (const auto markerIt = cleanedMeta.find("nodetool_entity");
                markerIt != cleanedMeta.end() && markerIt->is_object()) {
                if (const auto refIt = markerIt->find("reference_asset_id"); refIt != markerIt->end() && refIt->is_string()) {
                    refDep = trimmed(refIt->get<std::string>());
                }
                if (const auto loraIt = markerIt->find("lora"); loraIt != markerIt->end() && loraIt->is_object()) {
                    if (const auto loraAsset = loraIt->find("asset_id"); loraAsset != loraIt->end() && loraAsset->is_string()) {
                        loraDep = loraAsset->get<std::string>();
                    }
                }
            }

            visiting.insert(source.id);
            frame.expanded = true;
            frame.loaded = source;
            frame.sourceFile = *sourceFile;
            frame.fullHash = sourceHashes->full;
            frame.partialHash = sourceHashes->partial;
            frame.cleanedMeta = std::move(cleanedMeta);
            frame.refDepId = refDep;
            frame.loraDepId = loraDep;

            const std::size_t nextDepth = frame.depth + 1U;
            // Push dependencies (reverse order so reference_asset_id resolves before lora.asset_id).
            if (!loraDep.empty()) stack.push_back(Frame{loraDep, {}, nextDepth, false, {}, {}, {}, {}, {}, {}, {}});
            if (!refDep.empty()) stack.push_back(Frame{refDep, {}, nextDepth, false, {}, {}, {}, {}, {}, {}, {}});
            continue;
        }

        // All dependencies resolved: emit node in topological post-order.
        visiting.erase(frame.canonicalId);
        const std::string newId = transport::randomHex32();
        completed.emplace(frame.canonicalId, ResolvedNode{newId, true});
        CopyNodePlan plan;
        plan.source = std::move(frame.loaded);
        plan.sourceFile = std::move(frame.sourceFile);
        plan.fullHash = std::move(frame.fullHash);
        plan.partialHash = std::move(frame.partialHash);
        plan.cleanedMeta = std::move(frame.cleanedMeta);
        plan.refDepId = std::move(frame.refDepId);
        plan.loraDepId = std::move(frame.loraDepId);
        plan.newId = newId;
        copyOrder.push_back(std::move(plan));
        stack.pop_back();
    }

    const ResolvedNode rootResult = completed.at(rootCanonicalId);
    if (copyOrder.empty()) {
        m_out.result = {{"copied", false}};
        answerRow(rootResult.targetId);
        return std::move(m_out);
    }

    // Phase 2 (CPP-16): write durable copy_project journal before/as files are placed via PinnedDir,
    // then commit all rows + op commit marker in one fast SQLite transaction.
    const auto destRootDir = gapfiles::PinnedDir::openNoFollow(destIndex.folder());
    const auto destStagingDir = destRootDir ? destRootDir->openOrCreateRelativeDir(wire::pathFromUtf8(kStagingDir)) : std::nullopt;
    if (!destRootDir || !destStagingDir) {
        throw refuse(ErrorCode::GrantDenied, "destination staging directory cannot be opened safely without symlinks");
    }
    const std::string opId = transport::randomHex32();
    const std::string journalName = opId + ".json";
    const bool commitMarker = gapnames::hasDocumentMutationsTable(m_db);
    Json journalEntries = Json::array();
    const auto writeCopyJournal = [&]() {
        Json j = {
            {"state", "copy_project"},
            {"opId", opId},
            {"hasCommitMarker", commitMarker},
            {"userId", m_userId},
            {"destProjectId", destIndex.projectId},
            {"destFolder", wire::pathUtf8(destIndex.folder())},
            {"entries", journalEntries},
        };
        if (!destStagingDir->writeRelativeDurable(wire::pathFromUtf8(journalName), j.dump())) {
            throw refuse(ErrorCode::Internal, "cannot write copy_project recovery journal");
        }
    };

    FileChanges changes;
    std::string activeStagingPart;
    bool keepJournalOnError = false;
    try {
        // Resolve canonical dependency IDs for entity remapping.
        const auto resolveTargetId = [&](const std::string& depInput) -> std::string {
            const auto found = findAsset(m_db, m_userId, depInput);
            if (found) {
                if (const auto it = completed.find(found->id); it != completed.end()) return it->second.targetId;
            }
            if (const auto it = completed.find(depInput); it != completed.end()) return it->second.targetId;
            return depInput;
        };

        const auto importedDir = destRootDir->openOrCreateRelativeDir(wire::pathFromUtf8(kImportedDir));
        if (!importedDir) {
            throw refuse(ErrorCode::Validation,
                         "Destination directory 'Imported' traverses a symlink or cannot be created safely");
        }

        std::set<std::string> reservedNames;
        for (CopyNodePlan& plan : copyOrder) {
            if (const auto markerIt = plan.cleanedMeta.find("nodetool_entity");
                markerIt != plan.cleanedMeta.end() && markerIt->is_object()) {
                if (!plan.refDepId.empty()) (*markerIt)["reference_asset_id"] = resolveTargetId(plan.refDepId);
                if (!plan.loraDepId.empty()) {
                    if (const auto loraIt = markerIt->find("lora"); loraIt != markerIt->end() && loraIt->is_object()) {
                        (*loraIt)["asset_id"] = resolveTargetId(plan.loraDepId);
                    }
                }
            }
            plan.cleanedMeta["copied_from_asset_id"] = plan.source.id;
            plan.cleanedMeta["copied_from_hash"] = plan.partialHash;

            // CARBON-ASSET-CPP-2: stage into .nodetool/staging/<newId>.part first, verify hash &
            // (device, inode), record (target, device, inode, sha256) in the journal BEFORE publishing
            // via renameFromPinnedExclusive so a crash at any point leaves zero unindexed orphans.
            activeStagingPart = plan.newId + ".part";
            gapfiles::FileFacts stagedCopyFacts{};
            if (destStagingDir->copyFileExclusive(plan.sourceFile, activeStagingPart, &stagedCopyFacts) !=
                gapfiles::PlaceResult::Done) {
                (void)destStagingDir->unlinkEntry(activeStagingPart);
                activeStagingPart.clear();
                throw refuse(ErrorCode::Internal, "cannot stage copied file: " + gapfiles::lastError());
            }
            gapfiles::FileFacts stagedFacts{};
            const auto stagedHashes = gapnames::hashesOfEntry(*destStagingDir, activeStagingPart, &stagedFacts);
            if (!stagedHashes || !stagedFacts.regular || stagedHashes->full != plan.fullHash) {
                (void)destStagingDir->unlinkEntry(activeStagingPart);
                activeStagingPart.clear();
                throw refuse(ErrorCode::Internal, "staged copy does not match source asset");
            }

            const std::string stem = gapnames::fileStem(plan.source.name, plan.source.contentType);
            const std::string ext = gapnames::fileExtension(plan.source.contentType);
            const std::size_t entryIdx = journalEntries.size();
            journalEntries.push_back(Json::object());

            std::string placedRel;
            gapfiles::FileFacts placedFacts{};
            for (int attempt = 0; attempt < 64 && placedRel.empty(); ++attempt) {
                const std::string candidateRel =
                    chooseFreeFilePath(destIndex, destIndex.projectId, std::string(kImportedDir), stem, ext, reservedNames);
                const std::string leaf = directoryName(candidateRel);
                reservedNames.insert(leaf);

                journalEntries[entryIdx] = {
                    {"assetId", plan.newId},
                    {"target", candidateRel},
                    {"device", stagedFacts.device},
                    {"inode", stagedFacts.inode},
                    {"sha256", plan.fullHash},
                    {"stagingPart", activeStagingPart},
                };
                writeCopyJournal();

                const gapfiles::Renamed renamed =
                    importedDir->renameFromPinnedExclusive(*destStagingDir, activeStagingPart, leaf, false);
                if (renamed == gapfiles::Renamed::Done) {
                    if (!importedDir->sync() || !destStagingDir->sync()) {
                        const auto disposed =
                            importedDir->unlinkIfIdentityMatches(leaf, stagedFacts.device, stagedFacts.inode, plan.fullHash);
                        if (disposed != gapfiles::DisposeResult::Clean) keepJournalOnError = true;
                        activeStagingPart.clear();
                        throw refuse(ErrorCode::Internal, "cannot sync destination directory for " + candidateRel);
                    }
                    activeStagingPart.clear();
                    const auto st = importedDir->statEntry(leaf);
                    placedFacts = (st.status == gapfiles::FileFactsStatus::Ok && st.facts.regular) ? st.facts : stagedFacts;
                    placedRel = candidateRel;
                    break;
                }
                if (renamed == gapfiles::Renamed::Exists) continue;

                // Cross-device / unsupported exclusive rename fallback: keep sha256 in journal
                // without stale (device, inode) before copyFileExclusive so recover() verifies by sha256.
                journalEntries[entryIdx] = {
                    {"assetId", plan.newId},
                    {"target", candidateRel},
                    {"sha256", plan.fullHash},
                    {"stagingPart", activeStagingPart},
                };
                writeCopyJournal();

                const gapfiles::PlaceResult copyRes =
                    importedDir->copyFileExclusive(destStagingDir->path() / wire::pathFromUtf8(activeStagingPart),
                                                   leaf, &placedFacts);
                if (copyRes == gapfiles::PlaceResult::Exists) continue;
                if (copyRes == gapfiles::PlaceResult::SyncFailed) {
                    const auto disposed =
                        importedDir->unlinkIfIdentityMatches(leaf, placedFacts.device, placedFacts.inode, plan.fullHash);
                    if (disposed != gapfiles::DisposeResult::Clean) keepJournalOnError = true;
                    throw refuse(ErrorCode::Internal, "cannot sync destination directory for " + candidateRel);
                }
                if (copyRes != gapfiles::PlaceResult::Done) {
                    throw refuse(ErrorCode::Internal, "cannot copy into " + candidateRel + ": " + gapfiles::lastError());
                }
                (void)destStagingDir->unlinkEntry(activeStagingPart);
                activeStagingPart.clear();
                placedRel = candidateRel;
                journalEntries[entryIdx] = {
                    {"assetId", plan.newId},
                    {"target", placedRel},
                    {"device", placedFacts.device},
                    {"inode", placedFacts.inode},
                    {"sha256", plan.fullHash},
                };
                writeCopyJournal();
                break;
            }
            if (placedRel.empty()) {
                throw refuse(ErrorCode::InUse, "No free file name in Imported/ for copied asset");
            }
            plan.claimedRel = placedRel;
            plan.placedFacts = placedFacts;
            changes.add(std::nullopt, PinnedFileRef{destIndex.folder(), placedRel, placedFacts, plan.fullHash});
        }

        std::vector<wire::ChangeEvent> createdEvents;
        const std::string now = store::nowIso();
        {
            savesql::Transaction transaction(m_db);
            if (!transaction.open()) throw refuse(ErrorCode::Busy, "the database is busy");
            for (const CopyNodePlan& plan : copyOrder) {
                const std::string finalMeta =
                    gapnames::withFingerprint(plan.cleanedMeta, plan.placedFacts, plan.partialHash).dump();
                execute(m_db,
                        "INSERT INTO nodetool_assets (id, user_id, project_id, parent_id, name, content_type, workspace_path, size, duration, "
                        "metadata, favorite, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)",
                        {plan.newId, m_userId, destIndex.projectId, m_userId, plan.source.name, plan.source.contentType,
                         plan.claimedRel, static_cast<std::int64_t>(plan.placedFacts.size),
                         plan.source.duration ? savesql::Cell(*plan.source.duration) : savesql::Cell(nullptr),
                         finalMeta, now, now},
                        "the copied asset row");
                createdEvents.push_back(
                    gapnames::eventOf("asset", plan.newId, destIndex.projectId, wire::Change::Created, now, m_userId));
            }
            if (!gapnames::recordAssetOpCommit(m_db, m_userId, opId, rootResult.targetId, destIndex.projectId,
                                               copyOrder.back().claimedRel, now)) {
                throw refuse(ErrorCode::Internal, "the copy commit marker was not written");
            }
            if (!transaction.commit()) throw refuse(ErrorCode::Internal, "the copied asset rows were not committed");
        }
        changes.commit();
        (void)destStagingDir->unlinkEntry(journalName);
        gapnames::deleteAssetOpCommit(m_db, m_userId, opId);
        for (auto& ev : createdEvents) m_out.events.push_back(std::move(ev));
        m_out.result = {{"copied", rootResult.copied}};
        answerRow(rootResult.targetId);
        return std::move(m_out);
    } catch (...) {
        if (!activeStagingPart.empty()) (void)destStagingDir->unlinkEntry(activeStagingPart);
        // CPP-16: remove placed copies first; only drop the copy_project journal when cleanup succeeded,
        // otherwise keep the journal so startup recovery finishes removing uncommitted copies.
        if (changes.rollback() && !keepJournalOnError) {
            (void)destStagingDir->unlinkEntry(journalName);
        }
        throw;
    }
}

// assets.moveToProject (CPP-2, CPP-7, CPP-13, CPP-15, CPP-16): lock-and-reverify,
// durable move_project journal, PinnedDir copy + dir sync, CAS commit, and
// post-commit identity+hash-verified source unlink.
GapOutcome Write::moveToProject() {
    auto assetId = optionalString("assetId");
    if (!assetId || assetId->empty()) assetId = optionalString("id");
    const auto projectId = optionalString("projectId");
    if (!assetId || assetId->empty() || !projectId || projectId->empty()) {
        throw refuse(ErrorCode::Validation, "assets.moveToProject needs an assetId and a projectId");
    }
    if (*projectId != "default" && !ownsProject(m_db, m_userId, *projectId)) {
        throw refuse(ErrorCode::NotFound, "Project not found");
    }
    const auto destFolder = store::folderOf(m_db, m_userId, *projectId);
    if (!destFolder) throw refuse(ErrorCode::Unavailable, std::string(kFolderUnreachable));
    requireScope(destFolder->projectId, "Project " + destFolder->projectId);

    // CPP-7: lock-and-reverify sorted FolderLocks across source and destination projects.
    const auto folderLocks = acquireMatchingLocks([&]() -> std::set<std::string> {
        const Asset cur = requireAsset(*assetId);
        return {cur.projectId, destFolder->projectId};
    });

    Asset asset = requireAsset(*assetId);
    refuseSystem(asset);
    const std::string originalProjectId = asset.projectId;
    const std::string originalUpdatedAt = asset.updatedAt;
    if (!asset.hasProjectFile()) {
        if (asset.projectId != destFolder->projectId) {
            savesql::Transaction transaction(m_db);
            if (!transaction.open()) throw refuse(ErrorCode::Busy, "the database is busy");
            const std::string updatedAt = store::nextIsoAfter(asset.updatedAt);
            execute(m_db,
                    "UPDATE nodetool_assets SET project_id = ?, updated_at = ? "
                    "WHERE id = ? AND user_id = ? AND project_id = ? AND COALESCE(updated_at, '') = ?",
                    {destFolder->projectId, updatedAt, asset.id, m_userId, originalProjectId, originalUpdatedAt},
                    "the asset row");
            if (sqlite3_changes(m_db) == 0) throw refuse(ErrorCode::Conflict, "Asset changed. Reload it and try again.");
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
            execute(m_db,
                    "UPDATE nodetool_assets SET project_id = ?, updated_at = ? "
                    "WHERE id = ? AND user_id = ? AND project_id = ? AND COALESCE(updated_at, '') = ?",
                    {destFolder->projectId, updatedAt, asset.id, m_userId, originalProjectId, originalUpdatedAt},
                    "the asset row");
            if (sqlite3_changes(m_db) == 0) throw refuse(ErrorCode::Conflict, "Asset changed. Reload it and try again.");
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
    // CPP-2 & CPP-13: open source through PinnedDir no-follow and capture identity + full SHA-256.
    const auto srcRootDir = gapfiles::PinnedDir::openNoFollow(srcFolder->folder);
    const std::string oldParentRel = parentDirectory(oldPath);
    const std::string oldLeaf = directoryName(oldPath);
    const auto srcParentDir =
        srcRootDir ? srcRootDir->openRelativeDir(oldParentRel.empty() ? fs::path() : wire::pathFromUtf8(oldParentRel))
                   : std::nullopt;
    gapfiles::FileFacts oldFacts{};
    const auto oldHashes = srcParentDir ? gapnames::hashesOfEntry(*srcParentDir, oldLeaf, &oldFacts) : std::nullopt;
    const auto srcStored = gapnames::pathUnder(srcFolder->folder, oldPath);
    const auto srcReal = srcStored ? gapnames::fileInside(srcFolder->folder, *srcStored) : std::nullopt;
    if (!srcParentDir || !oldHashes || !oldFacts.regular || !srcReal) {
        throw refuse(ErrorCode::NotFound, "The file " + oldPath + " is not in the project folder");
    }

    Index destIndex;
    destIndex.projectId = destFolder->projectId;
    destIndex.root = destFolder->folder;
    destIndex.declared = declaredNested(destIndex.folder());
    const auto destRootDir = gapfiles::PinnedDir::openNoFollow(destFolder->folder);
    const auto destStagingDir = destRootDir ? destRootDir->openOrCreateRelativeDir(wire::pathFromUtf8(kStagingDir)) : std::nullopt;
    if (!destRootDir || !destStagingDir) {
        throw refuse(ErrorCode::GrantDenied, "destination staging directory cannot be opened safely without symlinks");
    }

    const SplitPath at = splitPath(oldPath);
    if (!at.directory.empty() && covers(destIndex, at.directory)) {
        throw refuse(ErrorCode::Validation,
                     "Path '" + at.directory + "' is in the folder of another project inside this one.");
    }
    const auto destParentDir =
        destRootDir->openOrCreateRelativeDir(at.directory.empty() ? fs::path() : wire::pathFromUtf8(at.directory));
    if (!destParentDir) {
        throw refuse(ErrorCode::Validation,
                     "Destination directory '" + at.directory + "' traverses a symlink or cannot be created safely");
    }

    const std::string opId = transport::randomHex32();
    const std::string journalName = opId + ".json";
    const std::string stagingPartName = opId + ".part";
    const bool commitMarker = gapnames::hasDocumentMutationsTable(m_db);
    const std::string updatedAt = store::nextIsoAfter(asset.updatedAt);

    // CARBON-ASSET-CPP-2: stage source bytes in dest .nodetool/staging/<opId>.part first,
    // verify identity + SHA-256, then durably write (target, device, inode, sha256) in the
    // moving_project journal BEFORE publishing into the destination project directory.
    gapfiles::FileFacts stagedCopyFacts{};
    if (destStagingDir->copyFileExclusive(*srcReal, stagingPartName, &stagedCopyFacts) !=
        gapfiles::PlaceResult::Done) {
        (void)destStagingDir->unlinkEntry(stagingPartName);
        throw refuse(ErrorCode::Internal, "cannot stage moved asset file: " + gapfiles::lastError());
    }
    gapfiles::FileFacts stagedFacts{};
    const auto stagedHashes = gapnames::hashesOfEntry(*destStagingDir, stagingPartName, &stagedFacts);
    if (!stagedHashes || !stagedFacts.regular || stagedHashes->full != oldHashes->full) {
        (void)destStagingDir->unlinkEntry(stagingPartName);
        throw refuse(ErrorCode::Internal, "staged move copy does not match source asset");
    }

    Json moveJournal = {
        {"state", "moving_project"},
        {"opId", opId},
        {"hasCommitMarker", commitMarker},
        {"userId", m_userId},
        {"assetId", asset.id},
        {"srcProjectId", srcFolder->projectId},
        {"srcFolder", wire::pathUtf8(srcFolder->folder)},
        {"oldTarget", oldPath},
        {"oldDevice", oldFacts.device},
        {"oldInode", oldFacts.inode},
        {"oldSha256", oldHashes->full},
        {"destProjectId", destFolder->projectId},
        {"destFolder", wire::pathUtf8(destFolder->folder)},
        {"sha256", oldHashes->full},
        {"stagingPart", stagingPartName},
        {"prevUpdatedAt", originalUpdatedAt},
        {"nextUpdatedAt", updatedAt},
    };

    ClaimedFile claimed;
    std::string activeMoveStage = stagingPartName;
    bool keepJournalOnPlaceErr = false;
    try {
        std::set<std::string> tried;
        for (int attempt = 0; attempt < 64 && claimed.relPath.empty(); ++attempt) {
            const std::string candidateRel =
                chooseFreeFilePath(destIndex, destFolder->projectId, at.directory, at.stem, at.extension, tried);
            const std::string leaf = directoryName(candidateRel);
            tried.insert(leaf);

            moveJournal["target"] = candidateRel;
            moveJournal["device"] = stagedFacts.device;
            moveJournal["inode"] = stagedFacts.inode;
            if (!destStagingDir->writeRelativeDurable(wire::pathFromUtf8(journalName), moveJournal.dump())) {
                throw refuse(ErrorCode::Internal, "cannot write move_project recovery journal");
            }

            const gapfiles::Renamed renamed =
                destParentDir->renameFromPinnedExclusive(*destStagingDir, activeMoveStage, leaf, false);
            if (renamed == gapfiles::Renamed::Done) {
                if (!destParentDir->sync() || !destStagingDir->sync()) {
                    const auto disposed =
                        destParentDir->unlinkIfIdentityMatches(leaf, stagedFacts.device, stagedFacts.inode, oldHashes->full);
                    if (disposed != gapfiles::DisposeResult::Clean) keepJournalOnPlaceErr = true;
                    activeMoveStage.clear();
                    throw refuse(ErrorCode::Internal, "cannot sync destination directory for " + candidateRel);
                }
                activeMoveStage.clear();
                const auto st = destParentDir->statEntry(leaf);
                claimed.relPath = candidateRel;
                claimed.facts = (st.status == gapfiles::FileFactsStatus::Ok && st.facts.regular) ? st.facts : stagedFacts;
                break;
            }
            if (renamed == gapfiles::Renamed::Exists) continue;

            // Cross-device / unsupported exclusive rename fallback: erase stale (device, inode)
            // while keeping sha256 durably journaled before copyFileExclusive.
            moveJournal.erase("device");
            moveJournal.erase("inode");
            if (!destStagingDir->writeRelativeDurable(wire::pathFromUtf8(journalName), moveJournal.dump())) {
                throw refuse(ErrorCode::Internal, "cannot write move_project recovery journal");
            }
            gapfiles::FileFacts placedFacts{};
            const gapfiles::PlaceResult copyRes =
                destParentDir->copyFileExclusive(destStagingDir->path() / wire::pathFromUtf8(activeMoveStage),
                                                 leaf, &placedFacts);
            if (copyRes == gapfiles::PlaceResult::Exists) continue;
            if (copyRes == gapfiles::PlaceResult::SyncFailed) {
                const auto disposed =
                    destParentDir->unlinkIfIdentityMatches(leaf, placedFacts.device, placedFacts.inode, oldHashes->full);
                if (disposed != gapfiles::DisposeResult::Clean) keepJournalOnPlaceErr = true;
                throw refuse(ErrorCode::Internal, "cannot sync destination directory for " + candidateRel);
            }
            if (copyRes != gapfiles::PlaceResult::Done) {
                throw refuse(ErrorCode::Internal, "cannot copy into " + candidateRel + ": " + gapfiles::lastError());
            }
            (void)destStagingDir->unlinkEntry(activeMoveStage);
            activeMoveStage.clear();
            claimed.relPath = candidateRel;
            claimed.facts = placedFacts;
            break;
        }
        if (claimed.relPath.empty()) {
            throw refuse(ErrorCode::InUse, "No free file name for moved asset");
        }
    } catch (...) {
        if (!activeMoveStage.empty()) (void)destStagingDir->unlinkEntry(activeMoveStage);
        if (!keepJournalOnPlaceErr) (void)destStagingDir->unlinkEntry(journalName);
        throw;
    }
    const std::string& newPath = claimed.relPath;
    FileChanges changes;
    changes.add(std::nullopt, PinnedFileRef{destFolder->folder, newPath, claimed.facts, oldHashes->full});

    moveJournal["state"] = "moved_project_staged";
    moveJournal["target"] = newPath;
    moveJournal["device"] = claimed.facts.device;
    moveJournal["inode"] = claimed.facts.inode;
    moveJournal["sha256"] = oldHashes->full;
    moveJournal.erase("stagingPart");
    (void)destStagingDir->writeRelativeDurable(wire::pathFromUtf8(journalName), moveJournal.dump());

    Ordered metadata = metadataOf(asset.metadata);
    if (metadata.is_object() && metadata.contains("workspace_mtime")) {
        metadata["workspace_mtime"] = claimed.facts.mtimeMs;
    }
    const std::optional<std::string> storedMetadata = metadata.is_null() ? std::nullopt : std::optional<std::string>(metadata.dump());

    // CPP-124: durably copy referenced undo snapshot blobs for model3d/text-document assets
    // under the already-held source & destination FolderLocks BEFORE committing the project move.
    if (tableExists(m_db, "document_undo_entries")) {
        std::unordered_set<std::string> blobHashes;
        Statement undoQ(m_db, "SELECT payload_format, forward_payload, inverse_payload FROM document_undo_entries "
                              "WHERE kind IN ('model3d', 'text-document') AND document_id = ?");
        undoQ.text(asset.id);
        while (undoQ.row()) {
            const Row ur = undoQ.all();
            const std::string fmt = savesql::textOf(ur, "payload_format");
            const std::string fwd = savesql::textOf(ur, "forward_payload");
            const std::string inv = savesql::textOf(ur, "inverse_payload");
            documentlive::collectNtLayerHashes(fwd, blobHashes);
            documentlive::collectNtLayerHashes(inv, blobHashes);
            if (fmt == "snapshot_ref") {
                if (auto h = documentlive::extractSnapshotBlobHash(fwd)) blobHashes.insert(std::move(*h));
                if (auto h = documentlive::extractSnapshotBlobHash(inv)) blobHashes.insert(std::move(*h));
            }
        }
        store::requireOk(m_db, undoQ, "undo blob scan for asset move");
        for (const std::string& hash : blobHashes) {
            const fs::path srcBlob = documentlive::undoBlobDir(srcFolder->folder) / hash;
            std::error_code ec;
            if (!fs::exists(srcBlob, ec)) continue;
            const auto blobBytes = documentlive::loadUndoBlob(srcFolder->folder, hash);
            if (!blobBytes) {
                throw refuse(ErrorCode::Corrupt, "undo snapshot blob " + hash + " failed integrity verification during asset move");
            }
            const std::string copiedHash = documentlive::storeUndoBlob(destFolder->folder, *blobBytes);
            if (copiedHash != hash) {
                throw refuse(ErrorCode::Internal, "copied undo snapshot blob hash mismatch during asset move");
            }
        }
    }

    try {
        savesql::Transaction transaction(m_db);
        if (!transaction.open()) throw refuse(ErrorCode::Busy, "the database is busy");
        execute(m_db,
                "UPDATE nodetool_assets SET project_id = ?, workspace_path = ?, metadata = ?, updated_at = ? "
                "WHERE id = ? AND user_id = ? AND project_id = ? AND COALESCE(updated_at, '') = ?",
                {destFolder->projectId, newPath,
                 storedMetadata ? savesql::Cell(*storedMetadata) : savesql::Cell(nullptr),
                 updatedAt, asset.id, m_userId, originalProjectId, originalUpdatedAt},
                "the moved asset row");
        if (sqlite3_changes(m_db) == 0) throw refuse(ErrorCode::Conflict, "Asset changed. Reload it and try again.");
        if (!gapnames::recordAssetOpCommit(m_db, m_userId, opId, asset.id, destFolder->projectId, newPath, updatedAt)) {
            throw refuse(ErrorCode::Internal, "the move commit marker was not written");
        }
        if (!transaction.commit()) throw refuse(ErrorCode::Internal, "the moved asset row was not committed");
    } catch (...) {
        // Roll back placed destination copy and remove journal if rollback succeeded.
        const std::string dstParentRel = parentDirectory(newPath);
        const std::string dstLeaf = directoryName(newPath);
        const auto dstParentDir =
            destRootDir->openRelativeDir(dstParentRel.empty() ? fs::path() : wire::pathFromUtf8(dstParentRel));
        if (dstParentDir && dstParentDir->unlinkIfIdentityMatches(dstLeaf, claimed.facts.device, claimed.facts.inode,
                                                                  oldHashes->full) == gapfiles::DisposeResult::Clean) {
            (void)destStagingDir->unlinkEntry(journalName);
        }
        changes.commit(); // Prevent double unlink in ~FileChanges (already handled above).
        throw;
    }
    changes.commit();

    // CPP-13: verify source still matches original identity & SHA-256 and is unreferenced before unlinking.
    bool keepDeferredJournal = false;
    if (!projectHasPathOwner(srcFolder->projectId, srcFolder->folder, oldPath)) {
        const auto disposed =
            srcParentDir->unlinkIfIdentityMatches(oldLeaf, oldFacts.device, oldFacts.inode, oldHashes->full);
        if (disposed == gapfiles::DisposeResult::Busy || disposed == gapfiles::DisposeResult::Failed) {
            keepDeferredJournal = true;
        }
    }
    if (!keepDeferredJournal) {
        (void)destStagingDir->unlinkEntry(journalName);
        gapnames::deleteAssetOpCommit(m_db, m_userId, opId);
    }
    asset.projectId = destFolder->projectId;
    asset.workspacePath = newPath;
    event(asset, wire::Change::Updated, updatedAt);
    answerRow(asset.id);
    return std::move(m_out);
}

// assets.collectLinked (CPP-2, CPP-15, CPP-17, CPP-18, CPP-25): reserve collect_path BEFORE
// creating visible media, stage & verify in .nodetool/staging, publish via PinnedDir, track
// newly-created vs pre-existing files so rollback never unlinks foreign files or post-commit files,
// and emit arrays in responsePayload with fixed-size scalar counts in result.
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
    const auto destRootDir = gapfiles::PinnedDir::openNoFollow(folder->folder);
    const auto stagingDir = destRootDir ? destRootDir->openOrCreateRelativeDir(wire::pathFromUtf8(kStagingDir)) : std::nullopt;
    if (!destRootDir || !stagingDir) {
        throw refuse(ErrorCode::GrantDenied, "project or staging directory cannot be opened safely without symlinks");
    }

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
        std::string stagingTempName;
        bool createdByThisOp = false;
        std::optional<gapfiles::FileFacts> createdFacts;
        std::string createdSha256;
        bool committed = false;
        std::string committedId;
        std::string committedName;
        std::string committedUpdatedAt;
        Asset committedAsset;
        try {
            const auto sourceFacts = gapfiles::factsOf(*sourcePath);
            const auto sourceHashes =
                (sourceFacts && sourceFacts->regular) ? gapnames::hashesOf(*sourcePath, sourceFacts->size) : std::nullopt;
            if (!sourceFacts || !sourceHashes) {
                throw refuse(ErrorCode::Internal, "Could not read linked source file");
            }

            // Reuse a crash-reserved `collect_path` copy if it still matches the linked source hash.
            // Note: createdByThisOp stays FALSE when reusing an existing file so rollback never removes it (CPP-18).
            if (freshMeta.is_object()) {
                if (const auto cpIt = freshMeta.find("collect_path");
                    cpIt != freshMeta.end() && cpIt->is_string() && !cpIt->get_ref<const std::string&>().empty()) {
                    if (const auto key = workspaceKey(cpIt->get<std::string>())) {
                        if (!covers(destIndex, *key) && !projectHasPathOwner(folder->projectId, folder->folder, *key)) {
                            const std::string pRel = parentDirectory(*key);
                            const std::string leaf = directoryName(*key);
                            if (const auto pDir = destRootDir->openRelativeDir(pRel.empty() ? fs::path() : wire::pathFromUtf8(pRel))) {
                                gapfiles::FileFacts existingFacts{};
                                if (const auto pHashes = gapnames::hashesOfEntry(*pDir, leaf, &existingFacts);
                                    pHashes && pHashes->partial == sourceHashes->partial) {
                                    targetRel = *key;
                                }
                            }
                        }
                    }
                }
            }

            if (targetRel.empty()) {
                // CPP-17: copy into hidden daemon-owned staging temp file, verify hash, persist
                // `collect_path` reservation FIRST, then atomically publish into Imported/ via PinnedDir!
                stagingTempName = "collect-" + transport::randomHex32() + ".part";
                gapfiles::FileFacts stagedTempFacts{};
                const gapfiles::PlaceResult stagedCopy =
                    stagingDir->copyFileExclusive(*sourcePath, stagingTempName, &stagedTempFacts);
                if (stagedCopy != gapfiles::PlaceResult::Done) {
                    (void)stagingDir->unlinkEntry(stagingTempName);
                    stagingTempName.clear();
                    throw refuse(ErrorCode::Internal, "Could not copy linked file into staging: " + gapfiles::lastError());
                }
                gapfiles::FileFacts verifyTempFacts{};
                const auto tempHashes = gapnames::hashesOfEntry(*stagingDir, stagingTempName, &verifyTempFacts);
                if (!tempHashes || tempHashes->partial != sourceHashes->partial || tempHashes->full != sourceHashes->full) {
                    (void)stagingDir->unlinkEntry(stagingTempName);
                    stagingTempName.clear();
                    throw refuse(ErrorCode::Internal, "The staged copy does not match the linked file");
                }

                const auto importedDir = destRootDir->openOrCreateRelativeDir(wire::pathFromUtf8(kImportedDir));
                if (!importedDir) {
                    throw refuse(ErrorCode::Validation, "Destination directory 'Imported' traverses a symlink or cannot be created safely");
                }
                const std::string stem = gapnames::fileStem(fresh->name, fresh->contentType);
                const std::string ext = gapnames::fileExtension(fresh->contentType);

                std::set<std::string> tried;
                for (int attempt = 0; attempt < 64 && targetRel.empty(); ++attempt) {
                    const std::string candidateRel =
                        chooseFreeFilePath(destIndex, folder->projectId, std::string(kImportedDir), stem, ext, tried);
                    const std::string leaf = directoryName(candidateRel);
                    tried.insert(leaf);

                    // Persist reservation BEFORE creating any visible file in Imported/ (CPP-17).
                    setCollectPath(fresh->id, candidateRel);

                    const gapfiles::Renamed renamed =
                        importedDir->renameFromPinnedExclusive(*stagingDir, stagingTempName, leaf, false);
                    if (renamed == gapfiles::Renamed::Done) {
                        if (!importedDir->sync() || !stagingDir->sync()) {
                            const auto st = importedDir->statEntry(leaf);
                            if (st.status == gapfiles::FileFactsStatus::Ok && st.facts.regular) {
                                (void)importedDir->unlinkIfIdentityMatches(leaf, st.facts.device, st.facts.inode, sourceHashes->full);
                            }
                            stagingTempName.clear();
                            throw refuse(ErrorCode::Internal, "Could not sync Imported directory after collecting linked file");
                        }
                        stagingTempName.clear();
                        const auto placedStat = importedDir->statEntry(leaf);
                        if (placedStat.status != gapfiles::FileFactsStatus::Ok || !placedStat.facts.regular) {
                            throw refuse(ErrorCode::Internal, "Collected file missing after publish");
                        }
                        targetRel = candidateRel;
                        createdByThisOp = true;
                        createdFacts = placedStat.facts;
                        createdSha256 = sourceHashes->full;
                        break;
                    }
                    if (renamed == gapfiles::Renamed::Exists) continue;
                    // Fallback when exclusive rename is refused/cross-device: copy exclusively via PinnedDir.
                    gapfiles::FileFacts placedFacts{};
                    const gapfiles::PlaceResult copyRes =
                        importedDir->copyFileExclusive(stagingDir->path() / wire::pathFromUtf8(stagingTempName), leaf, &placedFacts);
                    if (copyRes == gapfiles::PlaceResult::Exists) continue;
                    if (copyRes == gapfiles::PlaceResult::SyncFailed) {
                        (void)importedDir->unlinkIfIdentityMatches(leaf, placedFacts.device, placedFacts.inode, sourceHashes->full);
                        throw refuse(ErrorCode::Internal, "Could not sync Imported directory after collecting linked file");
                    }
                    if (copyRes != gapfiles::PlaceResult::Done) {
                        throw refuse(ErrorCode::Internal, "Could not place collected file: " + gapfiles::lastError());
                    }
                    (void)stagingDir->unlinkEntry(stagingTempName);
                    stagingTempName.clear();
                    targetRel = candidateRel;
                    createdByThisOp = true;
                    createdFacts = placedFacts;
                    createdSha256 = sourceHashes->full;
                    break;
                }
                if (targetRel.empty()) {
                    throw refuse(ErrorCode::InUse, "No free file name in Imported/ for collected asset");
                }
            }

            // Verify target via PinnedDir before DB commit.
            const std::string targetParentRel = parentDirectory(targetRel);
            const std::string targetLeaf = directoryName(targetRel);
            const auto targetParentDir =
                destRootDir->openRelativeDir(targetParentRel.empty() ? fs::path() : wire::pathFromUtf8(targetParentRel));
            gapfiles::FileFacts copyFacts{};
            const auto copyHashes =
                targetParentDir ? gapnames::hashesOfEntry(*targetParentDir, targetLeaf, &copyFacts) : std::nullopt;
            if (!targetParentDir || !copyHashes || !copyFacts.regular || copyHashes->partial != sourceHashes->partial) {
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
            const std::string finalMeta = gapnames::withFingerprint(cleaned, copyFacts, copyHashes->partial).dump();
            const std::string updatedAt = store::nextIsoAfter(current->updatedAt);
            execute(m_db,
                    "UPDATE nodetool_assets SET workspace_path = ?, external_path = NULL, project_id = ?, size = ?, "
                    "metadata = ?, updated_at = ? WHERE id = ? AND user_id = ?",
                    {targetRel, folder->projectId, static_cast<std::int64_t>(copyFacts.size), finalMeta, updatedAt,
                     current->id, m_userId},
                    "collected asset row");
            if (!transaction.commit()) throw refuse(ErrorCode::Internal, "the collected asset row was not committed");

            // CPP-18: immediately disarm filesystem rollback once commit succeeds.
            committed = true;
            committedId = current->id;
            committedName = current->name;
            committedUpdatedAt = updatedAt;
            committedAsset = *current;
            committedAsset.projectId = folder->projectId;
            committedAsset.workspacePath = targetRel;
            committedAsset.externalPath = std::nullopt;
        } catch (const std::exception& error) {
            if (!stagingTempName.empty()) (void)stagingDir->unlinkEntry(stagingTempName);
            if (!committed) {
                // CPP-18: only remove a file that THIS operation created, verified by identity + hash.
                if (createdByThisOp && createdFacts && !targetRel.empty()) {
                    const std::string pRel = parentDirectory(targetRel);
                    const std::string leaf = directoryName(targetRel);
                    if (const auto pDir = destRootDir->openRelativeDir(pRel.empty() ? fs::path() : wire::pathFromUtf8(pRel))) {
                        (void)pDir->unlinkIfIdentityMatches(leaf, createdFacts->device, createdFacts->inode, createdSha256);
                    }
                }
                if (createdByThisOp || !targetRel.empty()) {
                    try {
                        setCollectPath(fresh->id, std::nullopt);
                    } catch (...) {  // NOLINT(bugprone-empty-catch): best-effort reservation cleanup after collect failure
                    }
                }
            }
            failedArr.push_back({{"id", fresh->id}, {"name", fresh->name}, {"reason", error.what()}});
            continue;
        }

        // Post-commit event & report recording runs OUTSIDE the rollback catch block (CPP-18).
        event(committedAsset, wire::Change::Updated, committedUpdatedAt);
        copied.push_back({{"id", committedId}, {"name", committedName}, {"workspace_path", targetRel}});
    }

    // CPP-25: keep only fixed-size scalar counters in the frame result header and place
    // variable-length copied/skipped/failed arrays in responsePayload JSON.
    m_out.result = {{"copiedCount", static_cast<int>(copied.size())},
                    {"skippedCount", static_cast<int>(skipped.size())},
                    {"failedCount", static_cast<int>(failedArr.size())},
                    {"interrupted", false}};
    m_out.responsePayload = Json{{"copied", std::move(copied)},
                                 {"skipped", std::move(skipped)},
                                 {"failed", std::move(failedArr)}}.dump();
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
