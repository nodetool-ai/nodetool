#include "asset_directories.h"

#include "gap_files.h"
#include "gap_names.h"

#include "nodetool/daemon/wire/paths.h"

#include <algorithm>
#include <array>
#include <cstdio>
#include <filesystem>
#include <map>
#include <set>
#include <utility>
#include <vector>

namespace nodetool::daemon::server::assetdirs {
namespace {

namespace fs = std::filesystem;
using Json = nlohmann::json;
using savesql::Row;
using savesql::Statement;
using wire::ErrorCode;

bool isSpace(char c) noexcept { return c == ' ' || c == '\t' || c == '\n' || c == '\r' || c == '\f' || c == '\v'; }

std::string trimmed(const std::string& text) {
    std::size_t begin = 0;
    std::size_t end = text.size();
    while (begin < end && isSpace(text[begin])) ++begin;
    while (end > begin && isSpace(text[end - 1])) --end;
    return text.substr(begin, end - begin);
}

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

std::string projectDirectoryId(const std::string& projectId, const std::string& path) {
    return "dir:" + encodeComponent(projectId) + ":" + encodeComponent(path);
}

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

constexpr std::string_view kBase64Url = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

std::string toBase64Url(const std::string& bytes) {
    std::string out;
    std::uint32_t buffer = 0;
    int bits = 0;
    for (const char c : bytes) {
        buffer = (buffer << 8U) | static_cast<unsigned char>(c);
        bits += 8;
        while (bits >= 6) {
            bits -= 6;
            out.push_back(kBase64Url.at((buffer >> static_cast<unsigned>(bits)) & 0x3FU));
        }
    }
    if (bits > 0) out.push_back(kBase64Url.at((buffer << static_cast<unsigned>(6 - bits)) & 0x3FU));
    return out;
}

std::optional<std::string> fromBase64Url(const std::string& encoded) {
    std::string out;
    std::uint32_t buffer = 0;
    int bits = 0;
    for (const char c : encoded) {
        const auto index = kBase64Url.find(c);
        if (index == std::string_view::npos) return std::nullopt;
        buffer = (buffer << 6U) | static_cast<std::uint32_t>(index);
        bits += 6;
        if (bits >= 8) {
            bits -= 8;
            out.push_back(static_cast<char>((buffer >> static_cast<unsigned>(bits)) & 0xFFU));
        }
    }
    return out;
}

struct TreeCursor {
    std::string createdAt;
    std::string id;
};

std::string encodeTreeCursor(const Row& row) {
    return toBase64Url(Json::array({savesql::textOf(row, "created_at"), savesql::textOf(row, "id")}).dump());
}

TreeCursor decodeTreeCursor(const std::string& cursor) {
    const auto decoded = fromBase64Url(cursor);
    if (!decoded) throw store::refuse(ErrorCode::Validation, "Invalid cursor");
    const Json parsed = Json::parse(*decoded, nullptr, false);
    if (!parsed.is_array() || parsed.size() != 2U || !parsed[0].is_string() || !parsed[1].is_string()) {
        throw store::refuse(ErrorCode::Validation, "Invalid cursor");
    }
    return {parsed[0].get<std::string>(), parsed[1].get<std::string>()};
}

bool isSystemEntityMetadataText(const std::optional<std::string>& stored) {
    if (!stored || stored->empty()) return false;
    const Json parsed = Json::parse(*stored, nullptr, false);
    if (!parsed.is_object()) return false;
    if (const auto top = parsed.find("system"); top != parsed.end() && top->is_boolean() && top->get<bool>()) {
        return true;
    }
    if (const auto marker = parsed.find("nodetool_entity"); marker != parsed.end() && marker->is_object()) {
        if (const auto sys = marker->find("system"); sys != marker->end() && sys->is_boolean() && sys->get<bool>()) {
            return true;
        }
    }
    return false;
}

bool windowsDeviceName(const std::string& head) {
    const std::string name = gapnames::lower(head);
    if (name == "con" || name == "prn" || name == "aux" || name == "nul") return true;
    return name.size() == 4 && (name.starts_with("com") || name.starts_with("lpt")) && name[3] >= '1' && name[3] <= '9';
}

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

bool isHiddenDirectory(const std::string& name) { return name.starts_with('.') || name == "node_modules"; }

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

bool ownsProject(sqlite3* db, const std::string& userId, const std::string& projectId) {
    if (projectId == "personal:" + userId) return true;
    Statement query(db, "SELECT 1 FROM projects WHERE id = ? AND user_id = ? AND deleted_at IS NULL");
    return query.text(projectId).text(userId).row();
}

struct LegacyFolder {
    std::string name;
    std::optional<std::string> parentId;
};

struct Directory {
    std::string path;
    std::int64_t modifiedMs = 0;
};

struct Index {
    std::string projectId;
    std::optional<fs::path> root;
    std::set<std::string> declared;
    std::map<std::string, LegacyFolder> folders;
    std::vector<Row> assets;
    std::vector<std::string> folderPaths;
};

std::set<std::string> declaredNested(sqlite3* db, const std::string& userId, const fs::path& root) {
    std::set<std::string> out;
    for (const std::string& path : store::workspaceFolders(db, userId)) {
        std::error_code ec;
        const fs::path real = fs::canonical(wire::pathFromUtf8(path), ec);
        if (ec) continue;
        const fs::path relative = real.lexically_relative(root);
        if (relative.empty() || relative == "." || *relative.begin() == "..") continue;
        out.insert(gapnames::lower(wire::pathUtf8(relative.generic_string())));
    }
    return out;
}

bool isNested(const Index& index, const std::string& key) {
    if (key.empty() || !index.root || !workspaceKey(key)) return false;
    if (index.declared.contains(gapnames::lower(key))) return true;
    const auto under = gapnames::pathUnder(*index.root, key);
    std::error_code ec;
    return under && fs::is_directory(fs::symlink_status(*under, ec)) && fs::exists(fs::symlink_status(*under / ".nodetool", ec));
}

bool covers(const Index& index, const std::string& key) {
    for (std::size_t slash = key.find('/'); slash != std::string::npos && slash > 0; slash = key.find('/', slash + 1)) {
        if (isNested(index, key.substr(0, slash))) return true;
    }
    return isNested(index, key);
}

std::string pathOfFolder(const Index& index, const std::string& id, std::set<std::string>& seen) {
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

std::string directoryOfParent(const Index& index, const std::optional<std::string>& parentId) {
    if (!parentId || parentId->empty()) return {};
    if (const auto ref = parseDirectoryId(*parentId)) return ref->projectId == index.projectId ? ref->path : std::string();
    std::set<std::string> seen;
    return pathOfFolder(index, *parentId, seen);
}

std::string directoryOfRow(const Index& index, const Row& row) {
    if (const auto ws = savesql::optionalText(row, "workspace_path"); ws && !ws->empty()) return parentDirectory(*ws);
    return directoryOfParent(index, savesql::optionalText(row, "parent_id"));
}

Index loadIndex(sqlite3* db, const std::string& userId, const std::string& projectId) {
    Index index;
    index.projectId = projectId;
    if (const auto folder = store::folderOf(db, userId, projectId)) {
        index.root = folder->folder;
        index.declared = declaredNested(db, userId, *index.root);
    }
    {
        Statement query(db, "SELECT id, name, parent_id FROM nodetool_assets WHERE user_id = ? AND content_type = 'folder'");
        query.text(userId);
        while (query.row()) {
            const Row row = query.all();
            index.folders.emplace(savesql::textOf(row, "id"),
                                  LegacyFolder{savesql::textOf(row, "name"), savesql::optionalText(row, "parent_id")});
        }
        store::requireOk(db, query, "the read of the folder rows");
    }
    {
        std::vector<std::string> projectValues;
        const std::string projectClause = store::projectCondition("project_id", userId, projectId, projectValues);
        Statement query(db, "SELECT * FROM nodetool_assets WHERE user_id = ? AND " + projectClause + " ORDER BY created_at DESC, id DESC");
        query.text(userId);
        for (const std::string& value : projectValues) query.text(value);
        while (query.row()) {
            Row row = query.all();
            if (savesql::textOf(row, "content_type") == "folder") {
                std::set<std::string> seen;
                index.folderPaths.push_back(pathOfFolder(index, savesql::textOf(row, "id"), seen));
            } else if (!isSystemEntityMetadataText(savesql::optionalText(row, "metadata"))) {
                index.assets.push_back(std::move(row));
            }
        }
        store::requireOk(db, query, "the read of the project assets");
    }
    return index;
}

std::set<std::string> rowDirectories(const Index& index) {
    std::set<std::string> all;
    const auto add = [&all](std::string path) {
        for (; !path.empty() && !all.contains(path); path = parentDirectory(path)) all.insert(path);
    };
    for (const std::string& path : index.folderPaths) add(path);
    for (const Row& row : index.assets) add(directoryOfRow(index, row));
    return all;
}

std::vector<Directory> diskSubdirectories(const Index& index, const std::string& path) {
    if (!index.root) return {};
    if (!path.empty() && covers(index, path)) return {};
    const auto dir = path.empty() ? index.root : gapnames::pathUnder(*index.root, path);
    if (!dir) return {};
    std::error_code ec;
    const fs::file_status dirStatus = fs::symlink_status(*dir, ec);
    if (ec || fs::is_symlink(dirStatus) || !fs::is_directory(dirStatus)) return {};
    std::vector<Directory> out;
    for (auto it = fs::directory_iterator(*dir, ec); !ec && it != fs::directory_iterator(); it.increment(ec)) {
        const fs::file_status status = fs::symlink_status(it->path(), ec);
        if (ec || fs::is_symlink(status) || !fs::is_directory(status)) continue;
        const std::string name = wire::pathUtf8(it->path().filename());
        if (isHiddenDirectory(name)) continue;
        const std::string sub = joinDirectory(path, name);
        if (isNested(index, sub)) continue;
        const auto facts = gapfiles::factsOf(it->path());
        const std::int64_t mtime = facts ? static_cast<std::int64_t>(facts->mtimeMs) : 0;
        out.push_back(Directory{sub, mtime});
    }
    return out;
}

std::vector<Directory> allDiskDirectories(const Index& index) {
    std::vector<Directory> found;
    std::vector<std::string> pending{""};
    while (!pending.empty()) {
        const std::string next = std::move(pending.back());
        pending.pop_back();
        for (Directory& dir : diskSubdirectories(index, next)) {
            pending.push_back(dir.path);
            found.push_back(std::move(dir));
        }
    }
    return found;
}

std::vector<Directory> mergeDirectories(const std::vector<Directory>& disk, const std::vector<std::string>& fromRows) {
    std::map<std::string, Directory> byPath;
    for (const std::string& path : fromRows) byPath.emplace(path, Directory{path, 0});
    for (const Directory& dir : disk) byPath.insert_or_assign(dir.path, dir);
    std::vector<Directory> out;
    out.reserve(byPath.size());
    for (auto& [_, dir] : byPath) out.push_back(std::move(dir));
    std::sort(out.begin(), out.end(), [](const Directory& a, const Directory& b) {
        const std::string la = gapnames::lower(a.path);
        const std::string lb = gapnames::lower(b.path);
        return la != lb ? la < lb : a.path < b.path;
    });
    return out;
}

} // namespace

bool listsByDirectory(std::string_view projectId) noexcept { return !projectId.empty() && projectId != "default"; }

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

std::string directoryFolderId(const std::string& userId, const std::string& projectId, const std::string& path) {
    return path.empty() ? userId : projectDirectoryId(projectId, path);
}

std::optional<std::string> responseParentId(const std::string& userId, const std::string& projectId,
                                            const std::optional<std::string>& workspacePath,
                                            const std::optional<std::string>& storedParentId) {
    if (workspacePath && !workspacePath->empty() && listsByDirectory(projectId)) {
        return directoryFolderId(userId, projectId, parentDirectory(*workspacePath));
    }
    return storedParentId;
}

Json directoryFolderEntry(const std::string& userId, const std::string& projectId, const std::string& path, std::int64_t modifiedMs) {
    const std::string at = gapnames::isoOf(modifiedMs);
    return {{"id", directoryFolderId(userId, projectId, path)},
            {"user_id", userId},
            {"workflow_id", nullptr},
            {"parent_id", directoryFolderId(userId, projectId, parentDirectory(path))},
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

std::optional<Json> getDirectoryAsset(sqlite3* db, const std::string& userId, const std::string& id, const store::Scope& scope) {
    const auto ref = parseDirectoryId(id);
    if (!ref) return std::nullopt;
    if (!scope.all && !scope.covers(userId, ref->projectId)) {
        throw store::refuse(ErrorCode::GrantDenied, "asset is in a project outside the granted scope");
    }
    if (!ownsProject(db, userId, ref->projectId)) return Json(nullptr);
    return directoryFolderEntry(userId, ref->projectId, ref->path, 0);
}

Json listProjectDirectoryAssets(sqlite3* db, const std::string& userId, const std::string& projectId, const Json& query, std::int64_t limit,
                                const std::function<Json(const Row&)>& formatAsset) {
    const Index index = loadIndex(db, userId, projectId);
    const auto truthyStr = [&](const char* key) -> std::optional<std::string> {
        if (!query.contains(key) || !query[key].is_string()) return std::nullopt;
        const std::string& v = query[key].get_ref<const std::string&>();
        return v.empty() ? std::nullopt : std::optional<std::string>(v);
    };
    const auto contentType = truthyStr("content_type");
    const auto parentId =
        query.contains("parent_id") && query["parent_id"].is_string() ? std::optional<std::string>(query["parent_id"].get<std::string>())
                                                                      : std::nullopt;
    const bool recursive = query.contains("recursive") && query["recursive"].is_boolean() && query["recursive"].get<bool>();
    const std::string path = directoryOfParent(index, parentId);

    if (contentType && *contentType == "folder") {
        const std::set<std::string> fromRows = rowDirectories(index);
        std::vector<Directory> directories;
        if (parentId && !parentId->empty() && *parentId != userId) {
            if (recursive) {
                for (Directory& dir : mergeDirectories(allDiskDirectories(index),
                                                       std::vector<std::string>(fromRows.begin(), fromRows.end()))) {
                    if (dir.path != path && isWithinDirectory(dir.path, path)) {
                        directories.push_back(std::move(dir));
                    }
                }
            } else {
                std::vector<std::string> directFromRows;
                for (const std::string& dir : fromRows) {
                    if (parentDirectory(dir) == path) directFromRows.push_back(dir);
                }
                directories = mergeDirectories(diskSubdirectories(index, path), directFromRows);
            }
        } else {
            directories = mergeDirectories(allDiskDirectories(index),
                                           std::vector<std::string>(fromRows.begin(), fromRows.end()));
        }
        Json assets = Json::array();
        for (const Directory& dir : directories) assets.push_back(directoryFolderEntry(userId, projectId, dir.path, dir.modifiedMs));
        return {{"assets", std::move(assets)}, {"next", nullptr}};
    }

    const auto cursor = truthyStr("cursor");
    const auto search = truthyStr("search");
    const std::string searchLower = search ? gapnames::lower(*search) : std::string();
    const auto workflowId = truthyStr("workflow_id");
    const auto nodeId = truthyStr("node_id");
    const auto jobId = truthyStr("job_id");
    const auto timelineId = truthyStr("timeline_id");
    const bool favoriteOnly = query.contains("favorite") && query["favorite"].is_boolean() && query["favorite"].get<bool>();
    const bool hasFileFilters = search.has_value() || workflowId.has_value() || nodeId.has_value() ||
                                jobId.has_value() || timelineId.has_value() || favoriteOnly ||
                                (contentType && *contentType != "folder");

    std::vector<std::size_t> fileIndices;
    for (std::size_t i = 0; i < index.assets.size(); ++i) {
        const Row& row = index.assets[i];
        const std::string rowDir = directoryOfRow(index, row);
        if (!(recursive ? isWithinDirectory(rowDir, path) : (rowDir == path))) continue;
        if (contentType && *contentType != "folder") {
            const std::string rowType = savesql::textOf(row, "content_type");
            if (!rowType.starts_with(*contentType)) continue;
        }
        if (search) {
            if (gapnames::lower(savesql::textOf(row, "name")).find(searchLower) == std::string::npos) continue;
        }
        if (workflowId && savesql::textOf(row, "workflow_id") != *workflowId) continue;
        if (nodeId && savesql::textOf(row, "node_id") != *nodeId) continue;
        if (jobId && savesql::textOf(row, "job_id") != *jobId) continue;
        if (timelineId && savesql::textOf(row, "timeline_id") != *timelineId) continue;
        if (favoriteOnly && savesql::integerOf(row, "favorite") == 0) continue;
        fileIndices.push_back(i);
    }
    std::sort(fileIndices.begin(), fileIndices.end(), [&index](std::size_t a, std::size_t b) {
        const std::string ca = savesql::textOf(index.assets[a], "created_at");
        const std::string cb = savesql::textOf(index.assets[b], "created_at");
        if (ca != cb) return ca > cb;
        return savesql::textOf(index.assets[a], "id") > savesql::textOf(index.assets[b], "id");
    });

    std::size_t start = 0;
    if (cursor) {
        const TreeCursor key = decodeTreeCursor(*cursor);
        start = fileIndices.size();
        for (std::size_t i = 0; i < fileIndices.size(); ++i) {
            const Row& row = index.assets[fileIndices[i]];
            const std::string created = savesql::textOf(row, "created_at");
            const std::string id = savesql::textOf(row, "id");
            if (created < key.createdAt || (created == key.createdAt && id < key.id)) {
                start = i;
                break;
            }
        }
    }

    Json assets = Json::array();
    if (!cursor && !hasFileFilters) {
        std::vector<Directory> directories;
        if (recursive) {
            const std::set<std::string> fromRows = rowDirectories(index);
            for (Directory& dir : mergeDirectories(allDiskDirectories(index),
                                                   std::vector<std::string>(fromRows.begin(), fromRows.end()))) {
                if (dir.path != path && isWithinDirectory(dir.path, path)) {
                    directories.push_back(std::move(dir));
                }
            }
        } else {
            std::vector<std::string> directFromRows;
            for (const std::string& dir : rowDirectories(index)) {
                if (parentDirectory(dir) == path) directFromRows.push_back(dir);
            }
            directories = mergeDirectories(diskSubdirectories(index, path), directFromRows);
        }
        for (const Directory& dir : directories) {
            assets.push_back(directoryFolderEntry(userId, projectId, dir.path, dir.modifiedMs));
        }
    }

    const std::size_t pageLimit = limit > 0 ? static_cast<std::size_t>(limit) : 0U;
    const std::size_t end = std::min(fileIndices.size(), start + pageLimit);
    for (std::size_t i = start; i < end; ++i) {
        assets.push_back(formatAsset(index.assets[fileIndices[i]]));
    }
    Json next = nullptr;
    if (pageLimit > 0U && end < fileIndices.size() && end > start) {
        next = encodeTreeCursor(index.assets[fileIndices[end - 1U]]);
    }
    return {{"assets", std::move(assets)}, {"next", std::move(next)}};
}

} // namespace nodetool::daemon::server::assetdirs
