#include "save_files.h"

#include "gap_files.h"
#include "sketch_file.h"
#include "store_common.h"

#include "nodetool/daemon/transport.h"
#include "nodetool/daemon/wire/paths.h"

#include <algorithm>
#include <array>
#include <cctype>
#include <fstream>
#include <set>
#include <sstream>
#include <thread>

namespace nodetool::daemon::server::savefiles {
namespace {

namespace fs = std::filesystem;
using savejson::Ordered;
using savekinds::KindInfo;
using savesql::Row;
using savesql::Statement;

constexpr std::size_t kMaxFileStem = 100;
constexpr int kMaxFileSuffix = 100000;
// A lock file this old belongs to a process that ended (folder-lock-file.ts).
constexpr std::chrono::seconds kStaleLock{15};

std::string lower(std::string text) {
    std::transform(text.begin(), text.end(), text.begin(), [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
    return text;
}

// One code point of UTF-8 text at `at`, and its byte length. A broken byte is one code point.
std::pair<char32_t, std::size_t> codePoint(std::string_view text, std::size_t at) {
    const auto lead = static_cast<unsigned char>(text[at]);
    std::size_t length = lead >= 0xF0 ? 4 : lead >= 0xE0 ? 3 : lead >= 0xC0 ? 2 : 1;
    if (at + length > text.size()) length = 1;
    if (length == 1) return {lead, 1};
    char32_t value = lead & (0xFFU >> (length + 1));
    for (std::size_t i = 1; i < length; ++i) value = (value << 6U) | (static_cast<unsigned char>(text[at + i]) & 0x3FU);
    return {value, length};
}

// `\s` of a JavaScript regular expression.
bool jsSpace(char32_t c) {
    return c == ' ' || (c >= 0x09 && c <= 0x0D) || c == 0xA0 || c == 0x1680 || (c >= 0x2000 && c <= 0x200A) || c == 0x2028 ||
           c == 0x2029 || c == 0x202F || c == 0x205F || c == 0x3000 || c == 0xFEFF;
}

bool refusedInName(char32_t c) {
    return c < 0x20 || c == 0x7F || c == '<' || c == '>' || c == ':' || c == '"' || c == '/' || c == '\\' || c == '|' || c == '?' ||
           c == '*';
}

bool windowsReserved(const std::string& stem) {
    const std::string name = lower(stem);
    if (name == "con" || name == "prn" || name == "aux" || name == "nul") return true;
    return name.size() == 4 && (name.starts_with("com") || name.starts_with("lpt")) && std::isdigit(static_cast<unsigned char>(name[3])) != 0;
}

std::optional<std::string> readFile(const fs::path& path) {
    std::ifstream in(path, std::ios::binary);
    if (!in) return std::nullopt;
    std::ostringstream text;
    text << in.rdbuf();
    return text.str();
}

// A stored file path as a path inside the folder. Nullopt: it leaves the folder.
std::optional<fs::path> keyPath(const std::string& key) {
    if (key.empty() || key.front() == '/' || key.find('\\') != std::string::npos || key.find('\0') != std::string::npos) return std::nullopt;
    fs::path out;
    std::size_t start = 0;
    while (start <= key.size()) {
        const std::size_t slash = std::min(key.find('/', start), key.size());
        const std::string part = key.substr(start, slash - start);
        if (part.empty() || part == "." || part == "..") return std::nullopt;
        out /= wire::pathFromUtf8(part);
        start = slash + 1;
    }
    return out;
}

std::string directoryOf(const std::string& key) {
    const auto slash = key.rfind('/');
    return slash == std::string::npos ? std::string() : key.substr(0, slash);
}
std::string fileNameOf(const std::string& key) {
    const auto slash = key.rfind('/');
    return slash == std::string::npos ? key : key.substr(slash + 1);
}

struct Parsed {
    bool ok = false;
    std::string error;
    std::string id;  // empty: the file names no usable id
    Ordered body = Ordered::object();
};

bool documentId(const std::string& id) {
    if (id.empty() || id.size() > 128 || std::isalnum(static_cast<unsigned char>(id.front())) == 0) return false;
    return std::all_of(id.begin(), id.end(), [](unsigned char c) { return std::isalnum(c) != 0 || c == '_' || c == ':' || c == '.' || c == '-'; });
}

Parsed parseFile(const KindInfo& kind, const std::string& text) {
    Parsed out;
    // The bytes of a binary file that did not decode (documentText).
    if (text.starts_with('\0')) return {false, text.substr(1), {}, {}};
    Ordered value = Ordered::parse(text, nullptr, false);
    if (value.is_discarded()) return {false, "The file is not valid JSON", {}, {}};
    if (!value.is_object()) return {false, "The file is not a JSON object", {}, {}};
    if (!value.contains("format") || value["format"] != Ordered(kind.format)) {
        return {false, "The file's \"format\" must be \"" + std::string(kind.format) + "\"", {}, {}};
    }
    if (!value.contains("version") || value["version"] != Ordered(1)) return {false, "The file's \"version\" must be 1", {}, {}};
    out.ok = true;
    if (value.contains("id") && value["id"].is_string() && documentId(value["id"].get<std::string>())) out.id = value["id"].get<std::string>();
    for (const auto& [key, member] : value.items()) {
        if (key != "format" && key != "version" && key != "id") out.body[key] = member;
    }
    return out;
}

// The row with every column, by id and owner (D2).
std::optional<Row> rowOf(sqlite3* db, const KindInfo& kind, const std::string& userId, const std::string& id) {
    Statement query(db, "SELECT * FROM " + std::string(kind.table) + " WHERE id = ? AND user_id = ?");
    if (!query.text(id).text(userId).row()) return std::nullopt;
    return query.all();
}

void setFileError(sqlite3* db, const KindInfo& kind, const Row& row, const std::string& error) {
    if (savesql::optionalText(row, "file_error") == std::optional<std::string>(error)) return;
    Statement update(db, "UPDATE " + std::string(kind.table) + " SET file_error = ? WHERE id = ?");
    (void)update.text(error).text(savesql::textOf(row, "id")).done();
}

// Whether a directory above `key` is the folder of another project (NestedFolders.holds).
bool inNestedFolder(const FileContext& context, const fs::path& folder, const fs::path& file) {
    for (const std::string& other : store::workspaceFolders(context.db, context.userId)) {
        std::error_code ec;
        const fs::path nested = fs::weakly_canonical(wire::pathFromUtf8(other), ec);
        if (ec || nested == folder) continue;
        const fs::path below = nested.lexically_relative(folder);
        if (below.empty() || *below.begin() == ".." || *below.begin() == ".") continue;
        const fs::path inside = file.lexically_relative(nested);
        if (!inside.empty() && *inside.begin() != "..") return true;
    }
    return false;
}

bool authorized(const FileContext& context, const fs::path& folder) {
    for (const fs::path& root : context.roots) {
        std::error_code ec;
        const fs::path canonical = fs::weakly_canonical(root, ec);
        if (ec) continue;
        const fs::path relative = folder.lexically_relative(canonical);
        if (!relative.empty() && *relative.begin() != "..") return true;
    }
    return false;
}

// Writes `text`, the bytes of the file, at `path`. `exclusive`: only when nothing is there. Returns the hash, or nullopt.
std::optional<std::string> writeText(const fs::path& folder, const fs::path& path, const std::string& text, bool exclusive) {
    std::error_code ec;
    fs::create_directories(path.parent_path(), ec);
    if (ec || !store::insideFolder(folder, path)) return std::nullopt;
    if (exclusive && gapfiles::createExclusive(path) != gapfiles::Created::Done) return std::nullopt;
    // A link at the path is replaced, never followed: the write renames a new file over it.
    if (!gapfiles::writeFileAtomic(path, text)) return std::nullopt;
    return wire::sha256Hex(text);
}

// keepUnseenEdit of the server: the content of a file edit that `text`, the
// file text of `row`, is about to replace. Nullopt: the file may be replaced,
// because its content is the row's or is now a version. Otherwise the reason
// the content is refused, and the file must stay.
std::optional<std::string> keepUnseenEdit(const FileContext& context, const KindInfo& kind, const Row& row, const Parsed& parsed, const std::string& text) {
    if (!parsed.ok) return parsed.error;
    auto edited = savekinds::rowOfFileEdit(kind, row, parsed.body);
    if (auto* refusal = std::get_if<std::string>(&edited)) return std::move(*refusal);
    const Row& content = std::get<Row>(edited);
    // The same content in another layout is no edit to keep.
    if (savekinds::fileText(kind, content) == std::optional<std::string>(text)) return std::nullopt;
    if (!context.keepEdit) return std::nullopt;
    if (auto failure = context.keepEdit(kind, content)) return "the edit of the file was not kept as a version: " + *failure;
    return std::nullopt;
}

std::optional<std::string> writeLocked(const FileContext& context, const KindInfo& kind, const store::ProjectFolder& project, Row row) {
    const std::string id = savesql::textOf(row, "id");
    const auto text = savekinds::fileText(kind, row);
    if (!text) return "the stored " + std::string(kind.name) + " does not decode";
    const std::string stem = fileStem(savesql::textOf(row, "name"), kind.untitled);
    const fs::path& folder = project.folder;

    std::optional<std::string> path = savesql::optionalText(row, "file_path");
    std::optional<fs::path> file = path ? keyPath(*path) : std::nullopt;
    if (!file || inNestedFolder(context, folder, folder / *file) || !store::insideFolder(folder, folder / *file)) {
        path.reset();
        file.reset();
    }
    // Every comparison is on the document text. The hash is of the bytes on the disk.
    const std::optional<std::string> onDisk = file ? readFile(folder / *file) : std::nullopt;
    std::optional<std::string> current = onDisk ? std::optional<std::string>(documentText(kind, *onDisk)) : std::nullopt;
    std::optional<std::string> hash = onDisk ? std::optional<std::string>(wire::sha256Hex(*onDisk)) : std::nullopt;
    // The bytes of the file for `text`, made when a write needs them.
    std::optional<std::string> data;
    std::string dataError;
    const auto made = [&] {
        if (!data) data = fileBytes(kind, *text, dataError);
        return data.has_value();
    };
    if (path && current) {
        const Parsed parsed = parseFile(kind, *current);
        if (parsed.ok && !parsed.id.empty() && parsed.id != id) {
            // Another document's file is at the row's path. It is left alone.
            path.reset();
            current.reset();
        } else if (*current != *text && hash != savesql::optionalText(row, "file_hash")) {
            // The file was edited since NodeTool last wrote or imported it.
            if (const auto refusal = keepUnseenEdit(context, kind, row, parsed, *text)) {
                setFileError(context.db, kind, row, *refusal);
                return std::nullopt;
            }
        }
    }

    std::optional<std::string> target;
    const std::string suffix(kind.suffix);
    if (path && fileNameOf(*path) == stem + suffix) {
        target = path;
    } else {
        const std::string directory = path ? directoryOf(*path) : std::string(kind.directory);
        std::set<std::string> taken;
        std::error_code ec;
        for (fs::directory_iterator it(folder / wire::pathFromUtf8(directory), ec), end; !ec && it != end; it.increment(ec)) {
            taken.insert(lower(wire::pathUtf8(it->path().filename())));
        }
        std::set<std::string> recorded;
        {
            std::vector<std::string> values;
            const std::string condition = store::projectCondition("project_id", context.userId, project.projectId, values);
            Statement others(context.db, "SELECT file_path FROM " + std::string(kind.table) +
                                             " WHERE user_id = ? AND id != ? AND file_path IS NOT NULL AND " + condition);
            others.text(context.userId).text(id);
            for (const auto& value : values) others.text(value);
            while (others.row()) recorded.insert(lower(savesql::textOf(others.all(), "file_path")));
            // With no list of the recorded names, a free name is not known to be free.
            if (others.failed()) return std::string("the file names of the project were not read: ") + sqlite3_errmsg(context.db);
        }
        for (int n = 1; n <= kMaxFileSuffix && !target; ++n) {
            const std::string fileName = (n == 1 ? stem : stem + "-" + std::to_string(n)) + suffix;
            const std::string candidate = directory.empty() ? fileName : directory + "/" + fileName;
            const auto candidateKey = keyPath(candidate);
            if (path && lower(candidate) == lower(*path)) {
                target = path;
            } else if (candidateKey && taken.contains(lower(fileName)) && !recorded.contains(lower(candidate))) {
                // A file this document published before the row recorded it: a
                // save that stopped between the two steps. The row takes it back.
                const auto publishedBytes = readFile(folder / *candidateKey);
                const auto published = publishedBytes ? std::optional<std::string>(documentText(kind, *publishedBytes)) : std::nullopt;
                const Parsed own = published ? parseFile(kind, *published) : Parsed{};
                if (!own.ok || own.id != id) continue;
                if (*published != *text && keepUnseenEdit(context, kind, row, own, *text)) continue;
                target = candidate;
                if (path && current && file) gapfiles::removeFile(folder / *file);
                current = published;
                hash = wire::sha256Hex(*publishedBytes);
            } else if (!taken.contains(lower(fileName)) && !recorded.contains(lower(candidate))) {
                const auto candidatePath = keyPath(candidate);
                if (!candidatePath) return "the file name " + candidate + " is not valid";
                if (!made()) return "the file of the " + std::string(kind.name) + " was not made: " + dataError;
                hash = writeText(folder, folder / *candidatePath, *data, true);
                if (!hash) continue;
                target = candidate;
                if (path && current && file) gapfiles::removeFile(folder / *file);
                current = *text;
            }
        }
        if (!target) return "No free file name for \"" + stem + suffix + "\"";
    }
    if (current != text || !hash) {
        if (!made()) return "the file of the " + std::string(kind.name) + " was not made: " + dataError;
        hash = writeText(folder, folder / *keyPath(*target), *data, false);
        if (!hash) return "the file " + *target + " was not written: " + gapfiles::lastError();
    }
    Statement update(context.db, "UPDATE " + std::string(kind.table) + " SET file_path = ?, file_hash = ?, file_error = NULL WHERE id = ?");
    if (!update.text(*target).text(*hash).text(id).done()) return std::string("the file state was not recorded: ") + sqlite3_errmsg(context.db);
    return std::nullopt;
}

// Why a project row has no folder to write in (ProjectFolderUnavailableError
// of the server), or nullopt: no project row, or a virtual workspace.
std::optional<std::string> folderMissing(const FileContext& context, const std::string& projectId) {
    const bool personal = store::isLoose(projectId) || projectId == "personal:" + context.userId;
    Statement project(context.db, std::string("SELECT workspace_id FROM projects WHERE user_id = ? AND deleted_at IS NULL AND ") +
                                      (personal ? "kind = 'personal' ORDER BY created_at LIMIT 1" : "id = ?"));
    project.text(context.userId);
    if (!personal) project.text(projectId);
    if (!project.row()) return std::nullopt;
    const auto workspaceId = savesql::optionalText(project.all(), "workspace_id");
    // requireProjectFolder of the server: a project row with no folder is a failure. The save makes no workspace row (D13).
    if (!workspaceId || workspaceId->empty()) return "the folder of the project is not available: the project has no folder";
    Statement workspace(context.db, "SELECT path FROM nodetool_workspaces WHERE id = ? AND user_id = ?");
    if (!workspace.text(*workspaceId).text(context.userId).row()) return "the folder of the project is not available: it has no workspace row of the owner";
    const std::string path = savesql::textOf(workspace.all(), "path");
    // A path that is not on a disk is a virtual workspace, which holds no project files here.
    if (!wire::pathFromUtf8(path).is_absolute()) return std::nullopt;
    return "the folder of the project is not available: " + path;
}

} // namespace

std::string fileStem(std::string_view name, std::string_view untitled) {
    // Refused characters become spaces, runs of white space become one space.
    std::string cleaned;
    bool space = true;  // drops leading white space
    for (std::size_t at = 0; at < name.size();) {
        const auto [c, length] = codePoint(name, at);
        if (refusedInName(c) || jsSpace(c)) {
            if (!space) cleaned.push_back(' ');
            space = true;
        } else {
            cleaned.append(name.substr(at, length));
            space = false;
        }
        at += length;
    }
    while (!cleaned.empty() && cleaned.back() == ' ') cleaned.pop_back();
    cleaned.erase(0, cleaned.find_first_not_of('.'));
    std::string stem;
    std::size_t count = 0;
    for (std::size_t at = 0; at < cleaned.size() && count < kMaxFileStem; ++count) {
        const std::size_t length = codePoint(cleaned, at).second;
        stem.append(cleaned, at, length);
        at += length;
    }
    while (!stem.empty() && (stem.back() == '.' || stem.back() == ' ')) stem.pop_back();
    stem.erase(0, stem.find_first_not_of(' '));
    if (stem.empty()) return std::string(untitled);
    return windowsReserved(stem) ? stem + "-file" : stem;
}

std::string documentText(const KindInfo& kind, const std::string& bytes) {
    if (kind.kind != savekinds::Kind::Sketch) return bytes;
    std::string error;
    if (auto text = sketchfile::decode(bytes, error)) return std::move(*text);
    return std::string(1, '\0') + error;
}

std::optional<std::string> fileBytes(const KindInfo& kind, const std::string& text, std::string& error) {
    if (kind.kind != savekinds::Kind::Sketch) return text;
    return sketchfile::encode(text, error);
}

FolderLock::FolderLock(const fs::path& database, const std::string& userId, const std::string& projectId,
                       std::chrono::steady_clock::time_point deadline) {
    fs::path directory = database;
    directory += ".locks";
    std::error_code ec;
    fs::create_directories(directory, ec);
    std::string key = userId;
    key.push_back('\0');
    key += projectId;
    m_file = directory / (wire::sha256Hex(key).substr(0, 40) + ".lock");
    fs::path osPath = m_file;
    osPath += ".sqlite";

    // The operating system frees this lock when the process ends.
    sqlite3* raw = nullptr;
    // NOLINTNEXTLINE(bugprone-signed-bitwise): the open flags of SQLite are int macros
    const int flags = SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE | SQLITE_OPEN_NOMUTEX;
    const int rc = sqlite3_open_v2(wire::pathUtf8(osPath).c_str(), &raw, flags, nullptr);
    m_os.reset(raw);
    if (rc != SQLITE_OK) return;
    const auto left = [&] {
        return std::max<std::int64_t>(0, std::chrono::duration_cast<std::chrono::milliseconds>(deadline - std::chrono::steady_clock::now()).count());
    };
    (void)sqlite3_busy_timeout(raw, static_cast<int>(std::min<std::int64_t>(left(), 600000)));
    if (!savesql::exec(raw, "BEGIN EXCLUSIVE")) return;

    m_text = std::to_string(transport::selfPid()) + "\n" + "daemon\n" + transport::randomHex32() + "\n" + "daemon\n" +
             std::to_string(transport::nowMs()) + "\n";
    auto wait = std::chrono::milliseconds(5);
    while (true) {
        if (gapfiles::createExclusive(m_file) == gapfiles::Created::Done && gapfiles::writeFileAtomic(m_file, m_text)) {
            m_held = true;
            return;
        }
        // The holder of a fresh lock file is a process without the system lock, which heartbeats the file.
        const auto written = fs::last_write_time(m_file, ec);
        if (!ec && fs::file_time_type::clock::now() - written > kStaleLock) {
            gapfiles::removeFile(m_file);
            continue;
        }
        if (left() == 0) return;
        std::this_thread::sleep_for(wait);
        wait = std::min(wait * 2, std::chrono::milliseconds(200));
    }
}

FolderLock::~FolderLock() {
    try {
        if (m_held && readFile(m_file) == std::optional<std::string>(m_text)) gapfiles::removeFile(m_file);
    } catch (...) {  // NOLINT(bugprone-empty-catch): a lock file that stays is taken over as a stale one
    }
    if (m_os) (void)savesql::exec(m_os.get(), "ROLLBACK");
}

std::optional<std::string> writeProjectFile(const FileContext& context, const KindInfo& kind, const std::string& id) {
    if (kind.directory.empty()) return std::nullopt;
    const auto before = rowOf(context.db, kind, context.userId, id);
    if (!before) return std::nullopt;
    const std::string projectId = savesql::textOf(*before, "project_id");
    const auto project = store::folderOf(context.db, context.userId, projectId);
    if (!project) return folderMissing(context, projectId);
    if (!authorized(context, project->folder)) return "the project folder is outside the folders the host authorized";
    const FolderLock lock(context.database, context.userId, project->projectId, std::chrono::steady_clock::now() + std::chrono::seconds(30));
    if (!lock.held()) return "the folder lock of the project was not taken";
    // The row as it is under the lock: an import can have changed its file state.
    auto row = rowOf(context.db, kind, context.userId, id);
    if (!row) return std::nullopt;
    return writeLocked(context, kind, *project, std::move(*row));
}

std::optional<std::string> removeLeftFile(const FileContext& context, const KindInfo& kind, const std::string& id, const LeftFile& left, bool replay) {
    const auto project = store::folderOf(context.db, context.userId, left.projectId);
    const auto key = keyPath(left.path);
    if (!project || !key) return std::nullopt;
    if (!authorized(context, project->folder)) return "the folder of the project the document left is outside the folders the host authorized";
    const fs::path path = project->folder / *key;
    if (!store::insideFolder(project->folder, path)) return std::nullopt;
    const FolderLock lock(context.database, context.userId, project->projectId, std::chrono::steady_clock::now() + std::chrono::seconds(30));
    if (!lock.held()) return "the folder lock of the project the document left was not taken";
    const auto row = rowOf(context.db, kind, context.userId, id);
    // The document is back in the project it left: the file is its file again.
    if (row && store::answeredProject(context.userId, savesql::textOf(*row, "project_id")) == store::answeredProject(context.userId, left.projectId)) {
        return std::nullopt;
    }
    const auto bytes = readFile(path);
    if (!bytes) return std::nullopt;
    const auto text = std::optional<std::string>(documentText(kind, *bytes));
    const Parsed parsed = parseFile(kind, *text);
    // Another document's file took the path. It is not this document's to delete.
    if (parsed.ok && !parsed.id.empty() && parsed.id != id) return std::nullopt;
    if (replay && !(parsed.ok && parsed.id == id)) return std::nullopt;
    if (row && wire::sha256Hex(*bytes) != left.hash) {
        const auto own = savekinds::fileText(kind, *row);
        // An edit NodeTool has not seen is kept as a version. One that is not valid stays in place.
        if (own && *own != *text && keepUnseenEdit(context, kind, *row, parsed, *own)) {
            return "the edited file " + left.path + " of the moved document is not valid and was left in place";
        }
    }
    gapfiles::removeFile(path);
    return std::nullopt;
}

} // namespace nodetool::daemon::server::savefiles
