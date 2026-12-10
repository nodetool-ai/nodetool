#include "text_versions.h"

#include "gap_files.h"
#include "save_files.h"
#include "save_json.h"

#include "nodetool/daemon/transport.h"
#include "nodetool/daemon/wire/paths.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <fstream>
#include <limits>
#include <sstream>
#include <utility>

namespace nodetool::daemon::server {
namespace {

namespace fs = std::filesystem;
using savejson::Ordered;
using savesql::Transaction;
using store::Json;
using store::Refusal;
using store::Row;
using store::Scope;
using store::Statement;
using textversions::Context;
using wire::ErrorCode;

constexpr std::string_view kWrite = "assets.writeText";
constexpr std::string_view kVersions = "assets.textVersions";
constexpr std::string_view kVersion = "assets.textVersion";
constexpr std::string_view kCreateVersion = "assets.createTextVersion";
constexpr std::string_view kRenameVersion = "assets.renameTextVersion";
constexpr std::string_view kDeleteVersion = "assets.deleteTextVersion";
constexpr std::string_view kRestore = "assets.restoreTextVersion";
constexpr std::array kMethods{kWrite, kVersions, kVersion, kCreateVersion, kRenameVersion, kDeleteVersion, kRestore};

// Versions one list answers (TextDocumentVersion.listForAsset).
constexpr int kListLimit = 100;
// The longest version name, in UTF-16 units (the route's schema).
constexpr std::size_t kMaxNameLength = 200;
// Bytes hashed from each end of a file (PARTIAL_HASH_SPAN of asset-services).
constexpr std::size_t kPartialHashSpan = std::size_t{1024} * 1024;
constexpr std::string_view kReplacement = "\xEF\xBF\xBD";
constexpr std::string_view kByteOrderMark = "\xEF\xBB\xBF";

std::string text(const Row& row, std::string_view column) { return savesql::textOf(row, column); }

// ---- UTF-8 -----------------------------------------------------------------

// The UTF-8 decoder of the Encoding Standard: one U+FFFD for each maximal part of a sequence that is not UTF-8.
std::string decode(std::string_view bytes) {
    std::string out;
    out.reserve(bytes.size());
    std::size_t needed = 0;
    std::size_t seen = 0;
    std::size_t start = 0;
    unsigned lower = 0x80;
    unsigned upper = 0xBF;
    for (std::size_t i = 0; i < bytes.size();) {
        const auto byte = static_cast<unsigned char>(bytes[i]);
        if (needed == 0) {
            start = i;
            if (byte <= 0x7F) {
                out.push_back(bytes[i]);
            } else if (byte >= 0xC2 && byte <= 0xDF) {
                needed = 1;
            } else if (byte >= 0xE0 && byte <= 0xEF) {
                if (byte == 0xE0) lower = 0xA0;
                if (byte == 0xED) upper = 0x9F;
                needed = 2;
            } else if (byte >= 0xF0 && byte <= 0xF4) {
                if (byte == 0xF0) lower = 0x90;
                if (byte == 0xF4) upper = 0x8F;
                needed = 3;
            } else {
                out += kReplacement;
            }
            ++i;
            continue;
        }
        if (byte < lower || byte > upper) {
            // The part read so far is one error, and this byte starts again.
            needed = 0;
            seen = 0;
            lower = 0x80;
            upper = 0xBF;
            out += kReplacement;
            continue;
        }
        lower = 0x80;
        upper = 0xBF;
        ++seen;
        ++i;
        if (seen == needed) {
            out.append(bytes.substr(start, i - start));
            needed = 0;
            seen = 0;
        }
    }
    if (needed != 0) out += kReplacement;
    return out;
}

// String.length of JavaScript for valid UTF-8.
std::size_t utf16Length(std::string_view value) {
    std::size_t units = 0;
    for (const char c : value) {
        const auto byte = static_cast<unsigned char>(c);
        if ((byte & 0xC0U) == 0x80U) continue;
        units += byte >= 0xF0 ? 2 : 1;
    }
    return units;
}

// String.prototype.trim: the white space and the line ends of ECMAScript.
std::string trimmed(std::string_view value) {
    static constexpr std::array<std::string_view, 25> kSpaces{
        " ", "\t", "\n", "\v", "\f", "\r", "\xC2\xA0", "\xE1\x9A\x80", "\xE2\x80\x80", "\xE2\x80\x81", "\xE2\x80\x82", "\xE2\x80\x83", "\xE2\x80\x84",
        "\xE2\x80\x85", "\xE2\x80\x86", "\xE2\x80\x87", "\xE2\x80\x88", "\xE2\x80\x89", "\xE2\x80\x8A", "\xE2\x80\xA8", "\xE2\x80\xA9", "\xE2\x80\xAF",
        "\xE2\x81\x9F", "\xE3\x80\x80", "\xEF\xBB\xBF"};
    bool cut = true;
    while (cut) {
        cut = false;
        for (const std::string_view space : kSpaces) {
            if (value.starts_with(space)) {
                value.remove_prefix(space.size());
                cut = true;
            }
            if (value.ends_with(space)) {
                value.remove_suffix(space.size());
                cut = true;
            }
        }
    }
    return std::string(value);
}

// ---- the document ----------------------------------------------------------

// isMarkdownDocument of asset-services.
bool isMarkdown(const Row& asset) {
    const std::string contentType = text(asset, "content_type");
    if (contentType == "text/markdown" || contentType == "text/x-markdown") return true;
    std::string name = text(asset, "name");
    std::transform(name.begin(), name.end(), name.begin(), [](unsigned char c) { return static_cast<char>(c >= 'A' && c <= 'Z' ? c + 32 : c); });
    return name.ends_with(".md") || name.ends_with(".markdown");
}

// The owner's Markdown document `id` inside the scope (requireTextDocument, D2, 5.4).
Row requireDocument(sqlite3* db, const TextVersionRequest& request, const Scope& scope) {
    const std::string id = store::stringOf(request.params, "id");
    if (id.empty()) throw store::refuse(ErrorCode::Validation, request.method + " needs an id");
    auto found = store::findOwned(db, "nodetool_assets", request.userId, id);
    if (found.refusal) throw std::move(*found.refusal);
    if (!found.row || text(*found.row, "content_type") == "folder") throw store::refuse(ErrorCode::NotFound, "Document " + id + " was not found.");
    if (!scope.covers(request.userId, text(*found.row, "project_id"))) {
        throw store::refuse(ErrorCode::GrantDenied, "Document " + id + " is in a project outside the granted scope");
    }
    if (!isMarkdown(*found.row)) {
        throw store::refuse(ErrorCode::NotFound, text(*found.row, "name") + " is not a Markdown document (" + text(*found.row, "content_type") + ").");
    }
    return std::move(*found.row);
}

Ordered metadataOf(const Row& asset) {
    const auto stored = savesql::optionalText(asset, "metadata");
    if (!stored) return nullptr;
    Ordered parsed = Ordered::parse(*stored, nullptr, false);
    return parsed.is_discarded() ? Ordered(nullptr) : parsed;
}

// The file of a document in its project folder. A value.
struct DocumentFile {
    std::string projectId;  // the id the folder lock names
    fs::path path;
};

Refusal unreachable(const Row& asset) {
    return store::refuse(ErrorCode::NotFound, "The file of " + text(asset, "name") + " cannot be reached in its project folder.");
}

// A stored workspace path as a path under `folder`. Nullopt: it leaves the folder.
std::optional<fs::path> pathUnder(const fs::path& folder, const std::string& stored) {
    if (stored.empty() || stored.front() == '/' || stored.find('\\') != std::string::npos || stored.find('\0') != std::string::npos) return std::nullopt;
    fs::path out = folder;
    std::size_t start = 0;
    while (start <= stored.size()) {
        const std::size_t slash = std::min(stored.find('/', start), stored.size());
        const std::string part = stored.substr(start, slash - start);
        if (part.empty() || part == "." || part == "..") return std::nullopt;
        out /= wire::pathFromUtf8(part);
        start = slash + 1;
    }
    return out;
}

bool authorized(const Context& context, const fs::path& folder) {
    for (const fs::path& root : context.roots) {
        std::error_code ec;
        const fs::path canonical = fs::weakly_canonical(root, ec);
        if (ec) continue;
        const fs::path relative = folder.lexically_relative(canonical);
        if (!relative.empty() && *relative.begin() != "..") return true;
    }
    return false;
}

// Where the document's file is. Refuses a document with no file in a project
// folder, a folder that is not on this disk or not authorized, and a path
// that leaves the folder.
DocumentFile locate(sqlite3* db, const Context& context, const std::string& userId, const Row& asset) {
    const auto stored = savesql::optionalText(asset, "workspace_path");
    if (!stored || stored->empty()) {
        // An asset from before project folders has its bytes under a storage key, which only the server reads.
        throw store::refuse(ErrorCode::Unsupported, text(asset, "name") + " has no file in a project folder", {{"capability", nullptr}});
    }
    const auto project = store::folderOf(db, userId, text(asset, "project_id"));
    if (!project) throw unreachable(asset);
    if (!authorized(context, project->folder)) {
        throw store::refuse(ErrorCode::GrantDenied, "The project folder of " + text(asset, "name") + " is outside the folders the host authorized");
    }
    const auto path = pathUnder(project->folder, *stored);
    std::error_code ec;
    // A link is another file: the document's own file is a regular file under the folder.
    if (!path || !store::insideFolder(project->folder, *path) || fs::is_symlink(*path, ec)) throw unreachable(asset);
    return DocumentFile{project->projectId, *path};
}

std::optional<std::string> readBytes(const fs::path& path) {
    std::ifstream in(path, std::ios::binary);
    if (!in) return std::nullopt;
    std::ostringstream bytes;
    bytes << in.rdbuf();
    return bytes.str();
}

// The Markdown of the file now (readTextDocument). Nullopt: the file is missing.
std::optional<std::string> readCurrent(const Row& asset, const DocumentFile& file) {
    // The reconciler marked the file as gone: no reader gets its bytes (isProjectAssetOffline).
    const Ordered metadata = metadataOf(asset);
    if (metadata.is_object() && metadata.value("workspace_offline", Ordered(false)) == Ordered(true)) throw unreachable(asset);
    const auto bytes = readBytes(file.path);
    if (!bytes) return std::nullopt;
    return textversions::decodeUtf8(*bytes);
}

Refusal missingFile(const Row& asset) { return store::refuse(ErrorCode::NotFound, "The file of " + text(asset, "name") + " is missing."); }

// partialContentHash of asset-services: the first and the last span, then ":<size>".
std::string partialHash(std::string_view bytes) {
    const std::size_t headEnd = std::min(bytes.size(), kPartialHashSpan);
    const std::size_t tailStart = std::max(headEnd, bytes.size() > kPartialHashSpan ? bytes.size() - kPartialHashSpan : 0);
    std::string hashed(bytes.substr(0, headEnd));
    hashed += bytes.substr(tailStart);
    hashed += ":" + std::to_string(bytes.size());
    return wire::sha256Hex(hashed);
}

// ---- versions --------------------------------------------------------------

// One row of text_document_versions. A value.
struct Version {
    std::int64_t version = 0;
    std::optional<std::string> name;
    std::string saveType;
    std::optional<std::string> causeId;
    std::string content;
    std::string contentHash;
    std::string createdAt;
};

Version versionOf(const Row& row) {
    return Version{savesql::integerOf(row, "version"), savesql::optionalText(row, "name"), text(row, "save_type"),
                   savesql::optionalText(row, "cause_id"), text(row, "content"), text(row, "content_hash"), text(row, "created_at")};
}

// The version as the routes of the server answer it (versionResponse).
Json shown(const Version& version) {
    return {{"version", version.version},
            {"name", version.name ? Json(*version.name) : Json(nullptr)},
            {"save_type", version.saveType},
            {"cause_id", version.causeId ? Json(*version.causeId) : Json(nullptr)},
            {"created_at", version.createdAt},
            {"content_hash", version.contentHash}};
}

// Newest first.
std::vector<Version> listVersions(sqlite3* db, const std::string& assetId, int limit) {
    std::vector<Version> out;
    Statement query(db, "SELECT * FROM text_document_versions WHERE asset_id = ? ORDER BY version DESC LIMIT ?");
    query.text(assetId).integer(limit);
    while (query.row()) out.push_back(versionOf(query.all()));
    store::requireOk(db, query, "the read of the document versions");
    return out;
}

std::optional<Version> newestVersion(sqlite3* db, const std::string& assetId) {
    auto list = listVersions(db, assetId, 1);
    if (list.empty()) return std::nullopt;
    return std::move(list.front());
}

std::optional<Version> findVersion(sqlite3* db, const std::string& assetId, std::int64_t version) {
    Statement query(db, "SELECT * FROM text_document_versions WHERE asset_id = ? AND version = ? LIMIT 1");
    if (query.text(assetId).integer(version).row()) return versionOf(query.all());
    store::requireOk(db, query, "the read of a document version");
    return std::nullopt;
}

// The version a cause already took of the document.
std::optional<Version> findByCause(sqlite3* db, const std::string& assetId, const std::string& causeId) {
    Statement query(db, "SELECT * FROM text_document_versions WHERE asset_id = ? AND cause_id = ? ORDER BY version ASC LIMIT 1");
    if (query.text(assetId).text(causeId).row()) return versionOf(query.all());
    store::requireOk(db, query, "the read of the version of a cause");
    return std::nullopt;
}

// One write statement with text values. An SQL error refuses the operation, and the open transaction rolls back.
void execute(sqlite3* db, const std::string& sql, std::initializer_list<std::string> values, std::string_view what) {
    Statement statement(db, sql);
    for (const auto& value : values) statement.text(value);
    if (!statement.done()) throw store::refuse(ErrorCode::Internal, std::string(what) + " failed: " + sqlite3_errmsg(db));
}

// TextDocumentVersion.pruneAutosaves: the newest `keep` autosave versions stay.
void pruneAutosaves(sqlite3* db, const std::string& assetId, int keep) {
    std::vector<std::string> ids;
    {
        Statement query(db, "SELECT id FROM text_document_versions WHERE asset_id = ? AND save_type = 'autosave' ORDER BY version ASC");
        query.text(assetId);
        while (query.row()) ids.push_back(text(query.all(), "id"));
        store::requireOk(db, query, "the read of the autosave versions");
    }
    const std::size_t kept = static_cast<std::size_t>(std::max(0, keep));
    for (std::size_t i = 0; i + kept < ids.size(); ++i) {
        execute(db, "DELETE FROM text_document_versions WHERE id = ?", {ids.at(i)}, "the prune of an autosave version");
    }
}

// Why a version is taken (TextDocumentCause).
struct Cause {
    std::string saveType;
    std::string causeId;  // empty: none
};

// recordTextDocumentVersion: `content` as the next version, or the version the cause already took.
Version record(sqlite3* db, const Row& asset, const std::string& content, const Cause& cause, const std::optional<std::string>& name) {
    const std::string assetId = text(asset, "id");
    std::optional<Version> taken = cause.causeId.empty() ? std::nullopt : findByCause(db, assetId, cause.causeId);
    if (!taken) {
        std::int64_t next = 1;
        {
            Statement query(db, "SELECT MAX(version) AS value FROM text_document_versions WHERE asset_id = ?");
            if (query.text(assetId).row()) next = savesql::integerOf(query.all(), "value") + 1;
            store::requireOk(db, query, "the read of the newest version number");
        }
        Version made{next, name, cause.saveType, cause.causeId.empty() ? std::nullopt : std::optional<std::string>(cause.causeId),
                     content, wire::sha256Hex(content), store::nowIso()};
        Statement insert(db, "INSERT INTO text_document_versions (id, asset_id, user_id, name, version, save_type, cause_id, content, content_hash, created_at) "
                             "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
        insert.text(transport::randomHex32()).text(assetId).text(text(asset, "user_id"));
        insert.cell(made.name ? savesql::Cell(*made.name) : savesql::Cell(nullptr)).integer(made.version).text(made.saveType);
        insert.cell(made.causeId ? savesql::Cell(*made.causeId) : savesql::Cell(nullptr)).text(made.content).text(made.contentHash).text(made.createdAt);
        if (!insert.done()) throw store::refuse(ErrorCode::Internal, std::string("the document version was not written: ") + sqlite3_errmsg(db));
        taken = std::move(made);
    }
    if (cause.saveType == "autosave") pruneAutosaves(db, assetId, textversions::kKeptAutosaves);
    return std::move(*taken);
}

// ---- inputs ----------------------------------------------------------------

bool oneOf(std::string_view value, std::initializer_list<std::string_view> allowed) {
    return std::find(allowed.begin(), allowed.end(), value) != allowed.end();
}

// `params.version`: an integer from 1.
std::int64_t versionParam(const TextVersionRequest& request) {
    const auto it = request.params.find("version");
    if (it != request.params.end() && it->is_number()) {
        const double value = it->get<double>();
        if (std::floor(value) == value && value >= 1 && value <= static_cast<double>(std::numeric_limits<std::int32_t>::max())) {
            return static_cast<std::int64_t>(value);
        }
    }
    throw store::refuse(ErrorCode::Validation, request.method + " needs a version number from 1");
}

// `params.name`: absent, null or a string of at most 200 units. Nullopt: absent or null.
std::optional<std::string> nameParam(const TextVersionRequest& request) {
    const auto it = request.params.find("name");
    if (it == request.params.end() || it->is_null()) return std::nullopt;
    if (!it->is_string() || utf16Length(it->get_ref<const std::string&>()) > kMaxNameLength) {
        throw store::refuse(ErrorCode::Validation, "name must be a string of at most 200 characters");
    }
    return it->get<std::string>();
}

Scope scopeOf(const TextVersionRequest& request) {
    Scope scope = Scope::of(request.params);
    if (!scope.valid) throw store::invalidScope();
    return scope;
}

Refusal noVersion(const Row& asset, std::int64_t version) {
    return store::refuse(ErrorCode::NotFound, text(asset, "name") + " has no version " + std::to_string(version) + ".");
}

Refusal busy() { return store::refuse(ErrorCode::Busy, "the database is busy"); }

// ---- the file and the row --------------------------------------------------

// A document held for a write: its folder lock, then its transaction, then
// the row as it is inside both. Worker thread only. The destructor rolls the
// transaction back unless commit() ran, then frees the folder lock.
class HeldDocument {
public:
    HeldDocument(sqlite3* db, const Context& context, const TextVersionRequest& request)
        : m_db(db), m_userId(request.userId), m_scope(scopeOf(request)), m_asset(requireDocument(db, request, m_scope)),
          m_file(locate(db, context, request.userId, m_asset)),
          m_lock(context.database, request.userId, m_file.projectId, std::chrono::steady_clock::now() + std::chrono::seconds(30)),
          m_transaction(db) {
        if (!m_lock.held()) throw store::refuse(ErrorCode::Busy, "the folder lock of the project was not taken");
        if (!m_transaction.open()) throw busy();
        // The row under the lock and inside the transaction decides.
        const std::string project = text(m_asset, "project_id");
        m_asset = requireDocument(db, request, m_scope);
        if (text(m_asset, "project_id") != project) {
            throw store::refuse(ErrorCode::Conflict, text(m_asset, "name") + " moved to another project. Repeat the request.",
                                {{"currentUpdatedAt", text(m_asset, "updated_at")}});
        }
        m_file = locate(db, context, request.userId, m_asset);
    }

    const Row& asset() const noexcept { return m_asset; }
    std::string id() const { return text(m_asset, "id"); }
    std::optional<std::string> current() const { return readCurrent(m_asset, m_file); }

    // replaceProjectAssetBytes and the save of the row: the bytes of the file,
    // then its fingerprint, its size and a later updated_at on the row.
    void replaceBytes(const std::string& markdown) {
        if (!m_replaced) {
            m_before = readBytes(m_file.path);
            m_replaced = true;
        }
        std::error_code ec;
        fs::create_directories(m_file.path.parent_path(), ec);
        if (!gapfiles::writeFileAtomic(m_file.path, markdown)) {
            throw store::refuse(ErrorCode::Internal, "cannot write the file of " + text(m_asset, "name") + ": " + gapfiles::lastError());
        }
        const auto facts = gapfiles::factsOf(m_file.path);
        Ordered metadata = Ordered::object();
        if (const Ordered stored = metadataOf(m_asset); stored.is_object()) {
            for (const auto& [key, value] : stored.items()) {
                if (key != "workspace_offline") metadata[key] = value;
            }
        }
        const std::uint64_t size = facts ? facts->size : markdown.size();
        metadata["workspace_size"] = size;
        if (facts) metadata["workspace_mtime"] = facts->mtimeMs;
        metadata["workspace_hash"] = partialHash(markdown);
        // New bytes are a new revision: updated_at moves forward even inside one millisecond.
        m_updatedAt = store::nextIsoAfter(text(m_asset, "updated_at"));
        Statement update(m_db, "UPDATE nodetool_assets SET size = ?, metadata = ?, content_hash = NULL, updated_at = ? WHERE id = ? AND user_id = ?");
        update.integer(static_cast<std::int64_t>(size)).text(metadata.dump()).text(m_updatedAt).text(id()).text(m_userId);
        if (!update.done() || sqlite3_changes(m_db) != 1) {
            const std::string why = sqlite3_errmsg(m_db);
            putBack();
            throw store::refuse(ErrorCode::Internal, "the asset row was not written: " + why);
        }
    }

    // Ends the transaction. A commit that fails puts the bytes of the file back.
    void commit() {
        if (m_transaction.commit()) return;
        putBack();
        throw store::refuse(ErrorCode::Internal, "the write of " + text(m_asset, "name") + " was not committed");
    }

    // The file as it was before replaceBytes, for a refusal after it.
    void putBack() noexcept {
        if (!m_replaced) return;
        try {
            if (m_before) (void)gapfiles::writeFileAtomic(m_file.path, *m_before);
            else gapfiles::removeFile(m_file.path);
        } catch (...) {  // NOLINT(bugprone-empty-catch): the refusal that follows names the failed write
        }
        m_replaced = false;
    }

    // The updated_at the row has after this operation.
    std::string updatedAt() const { return m_updatedAt.empty() ? text(m_asset, "updated_at") : m_updatedAt; }
    bool wrote() const noexcept { return !m_updatedAt.empty(); }

    wire::ChangeEvent event() const {
        wire::ChangeEvent event;
        event.kind = "asset";
        event.id = id();
        // A loose row is in its owner's Personal project, the id a read answers and a scope names (5.4).
        event.projectId = store::answeredProject(m_userId, text(m_asset, "project_id"));
        event.change = wire::Change::Updated;
        event.revision = wire::Revision{m_updatedAt, std::nullopt};
        event.ownerId = m_userId;
        return event;
    }

private:
    sqlite3* m_db;  // borrowed from the worker for the length of one operation
    std::string m_userId;
    Scope m_scope;
    Row m_asset;
    DocumentFile m_file;
    savefiles::FolderLock m_lock;
    Transaction m_transaction;
    // The bytes of the file before the first replaceBytes. Nullopt: there was no file.
    std::optional<std::string> m_before;
    bool m_replaced = false;
    std::string m_updatedAt;
};

// Runs `body` on a held document. A refusal after the file changed puts its bytes back.
template<class Body> TextVersionOutcome withHeld(sqlite3* db, const Context& context, const TextVersionRequest& request, Body body) {
    HeldDocument held(db, context, request);
    try {
        TextVersionOutcome out = body(held);
        held.commit();
        if (held.wrote()) out.events.push_back(held.event());
        return out;
    } catch (...) {
        held.putBack();
        throw;
    }
}

// ---- operations ------------------------------------------------------------

// writeTextDocument: the version of the replaced content when the cause is due one, then the bytes.
TextVersionOutcome write(sqlite3* db, const Context& context, const TextVersionRequest& request) {
    const Json& params = request.params;
    if (!textversions::isUtf8(request.payload)) throw store::refuse(ErrorCode::Validation, "the Markdown is not valid UTF-8");
    std::optional<Cause> cause;
    if (const auto it = params.find("cause"); it != params.end() && !it->is_null()) {
        const std::string saveType = store::stringOf(*it, "saveType");
        if (!it->is_object() || !oneOf(saveType, {"agent_turn", "workflow_run", "manual", "autosave", "restore"})) {
            throw store::refuse(ErrorCode::Validation, "cause.saveType must be agent_turn, workflow_run, manual, autosave or restore");
        }
        cause = Cause{saveType, store::stringOf(*it, "causeId")};
    }
    const std::string expected = store::stringOf(params, "expectedUpdatedAt");
    return withHeld(db, context, request, [&](HeldDocument& held) {
        const Row& asset = held.asset();
        if (!expected.empty() && text(asset, "updated_at") != expected) {
            throw store::refuse(ErrorCode::Conflict, text(asset, "name") + " changed since it was read. Read it again and repeat the edit.",
                                {{"currentUpdatedAt", text(asset, "updated_at")}});
        }
        Json version = nullptr;
        if (cause) {
            const auto previous = held.current();
            if (previous && *previous != request.payload) {
                // An automatic write keeps no copy the newest version holds.
                const bool automatic = cause->saveType == "agent_turn" || cause->saveType == "autosave";
                const auto newest = automatic ? newestVersion(db, held.id()) : std::nullopt;
                if (!newest || newest->contentHash != wire::sha256Hex(*previous)) version = shown(record(db, asset, *previous, *cause, std::nullopt));
            }
        }
        held.replaceBytes(request.payload);
        TextVersionOutcome out;
        out.result = {{"revision", {{"updatedAt", held.updatedAt()}, {"schemaVersion", nullptr}}}, {"version", std::move(version)}};
        return out;
    });
}

// restoreTextDocumentVersion: a copy of an unsaved draft, the restored content, then a new latest version.
TextVersionOutcome restore(sqlite3* db, const Context& context, const TextVersionRequest& request) {
    const std::int64_t number = versionParam(request);
    return withHeld(db, context, request, [&](HeldDocument& held) {
        const Row& asset = held.asset();
        const auto restored = findVersion(db, held.id(), number);
        if (!restored) throw noVersion(asset, number);
        const auto current = held.current();
        const auto newest = newestVersion(db, held.id());
        TextVersionOutcome out;
        if (current && *current == restored->content) {
            out.result = {{"restoredVersion", restored->version}, {"latestVersion", newest ? newest->version : restored->version},
                          {"revision", {{"updatedAt", held.updatedAt()}, {"schemaVersion", nullptr}}}, {"changed", false}};
            return out;
        }
        if (current && (!newest || newest->contentHash != wire::sha256Hex(*current))) {
            (void)record(db, asset, *current, Cause{"restore", {}}, std::nullopt);
        }
        held.replaceBytes(restored->content);
        const std::string label = restored->name && !restored->name->empty() ? *restored->name : "Version " + std::to_string(restored->version);
        const Version latest = record(db, asset, restored->content, Cause{"restore", {}}, "Restored from " + label);
        out.result = {{"restoredVersion", restored->version}, {"latestVersion", latest.version},
                      {"revision", {{"updatedAt", held.updatedAt()}, {"schemaVersion", nullptr}}}, {"changed", true}};
        return out;
    });
}

// The body of the `createVersion` route: the content of the file as a version.
TextVersionOutcome createVersion(sqlite3* db, const Context& context, const TextVersionRequest& request) {
    const Json& params = request.params;
    const std::string saveType = params.contains("saveType") ? store::stringOf(params, "saveType") : std::string("manual");
    if (!oneOf(saveType, {"manual", "autosave", "agent_turn"})) {
        throw store::refuse(ErrorCode::Validation, "saveType must be manual, autosave or agent_turn");
    }
    const auto name = nameParam(request);
    const Scope scope = scopeOf(request);
    Transaction transaction(db);
    if (!transaction.open()) throw busy();
    const Row asset = requireDocument(db, request, scope);
    const auto content = readCurrent(asset, locate(db, context, request.userId, asset));
    if (!content) throw missingFile(asset);
    TextVersionOutcome out;
    out.result = {{"version", nullptr}};
    // An automatic checkpoint of unchanged content would only stack copies.
    const bool automatic = saveType == "autosave" || (saveType == "agent_turn" && (!name || trimmed(*name).empty()));
    if (automatic) {
        const auto newest = newestVersion(db, text(asset, "id"));
        if (newest && newest->contentHash == wire::sha256Hex(*content)) return out;
    }
    out.result["version"] = shown(record(db, asset, *content, Cause{saveType, store::stringOf(params, "causeId")}, name));
    if (!transaction.commit()) throw store::refuse(ErrorCode::Internal, "the document version was not committed");
    return out;
}

TextVersionOutcome renameVersion(sqlite3* db, const TextVersionRequest& request) {
    const std::int64_t number = versionParam(request);
    std::optional<std::string> name = nameParam(request);
    if (name) {
        *name = trimmed(*name);
        if (name->empty()) name.reset();
    }
    const Scope scope = scopeOf(request);
    Transaction transaction(db);
    if (!transaction.open()) throw busy();
    const Row asset = requireDocument(db, request, scope);
    auto version = findVersion(db, text(asset, "id"), number);
    if (!version) throw noVersion(asset, number);
    Statement update(db, "UPDATE text_document_versions SET name = ? WHERE asset_id = ? AND version = ?");
    update.cell(name ? savesql::Cell(*name) : savesql::Cell(nullptr)).text(text(asset, "id")).integer(number);
    if (!update.done()) throw store::refuse(ErrorCode::Internal, std::string("the version was not renamed: ") + sqlite3_errmsg(db));
    if (!transaction.commit()) throw store::refuse(ErrorCode::Internal, "the rename of the version was not committed");
    version->name = std::move(name);
    TextVersionOutcome out;
    out.result = {{"version", shown(*version)}};
    return out;
}

TextVersionOutcome deleteVersion(sqlite3* db, const TextVersionRequest& request) {
    const std::int64_t number = versionParam(request);
    const Scope scope = scopeOf(request);
    Transaction transaction(db);
    if (!transaction.open()) throw busy();
    const Row asset = requireDocument(db, request, scope);
    if (!findVersion(db, text(asset, "id"), number)) throw noVersion(asset, number);
    Statement remove(db, "DELETE FROM text_document_versions WHERE asset_id = ? AND version = ?");
    remove.text(text(asset, "id")).integer(number);
    if (!remove.done()) throw store::refuse(ErrorCode::Internal, std::string("the version was not deleted: ") + sqlite3_errmsg(db));
    if (!transaction.commit()) throw store::refuse(ErrorCode::Internal, "the delete of the version was not committed");
    TextVersionOutcome out;
    out.result = {{"deletedVersion", number}};
    return out;
}

TextVersionOutcome listOf(sqlite3* db, const TextVersionRequest& request) {
    const Row asset = requireDocument(db, request, scopeOf(request));
    Json versions = Json::array();
    for (const Version& version : listVersions(db, text(asset, "id"), kListLimit)) versions.push_back(shown(version));
    TextVersionOutcome out;
    out.payload = Json{{"versions", std::move(versions)}}.dump();
    return out;
}

TextVersionOutcome getOf(sqlite3* db, const TextVersionRequest& request) {
    const std::int64_t number = versionParam(request);
    const Row asset = requireDocument(db, request, scopeOf(request));
    const auto version = findVersion(db, text(asset, "id"), number);
    if (!version) throw store::refuse(ErrorCode::NotFound, "Version " + std::to_string(number) + " not found");
    Json body = shown(*version);
    body["content"] = version->content;
    TextVersionOutcome out;
    out.payload = body.dump();
    return out;
}

TextVersionOutcome dispatch(sqlite3* db, const Context& context, const TextVersionRequest& request) {
    if (!request.params.is_object()) throw store::refuse(ErrorCode::Validation, request.method + " needs an object of params");
    if (request.method == kWrite) return write(db, context, request);
    if (request.method == kRestore) return restore(db, context, request);
    if (request.method == kCreateVersion) return createVersion(db, context, request);
    if (request.method == kRenameVersion) return renameVersion(db, request);
    if (request.method == kDeleteVersion) return deleteVersion(db, request);
    if (request.method == kVersions) return listOf(db, request);
    if (request.method == kVersion) return getOf(db, request);
    throw store::refuse(ErrorCode::Unsupported, "unknown method " + request.method, {{"capability", nullptr}});
}

TextVersionOutcome refused(wire::WireError error) {
    TextVersionOutcome out;
    out.error = std::move(error);
    return out;
}

} // namespace

namespace textversions {

bool serves(std::string_view method) noexcept { return std::find(kMethods.begin(), kMethods.end(), method) != kMethods.end(); }
bool takesPayload(std::string_view method) noexcept { return method == kWrite; }
bool answersPayload(std::string_view method) noexcept { return method == kVersions || method == kVersion; }

bool isUtf8(std::string_view bytes) { return decode(bytes) == bytes; }

std::string decodeUtf8(std::string_view bytes) {
    if (bytes.starts_with(kByteOrderMark)) bytes.remove_prefix(kByteOrderMark.size());
    return decode(bytes);
}

void removeForAsset(sqlite3* db, const std::string& assetId) {
    execute(db, "DELETE FROM text_document_versions WHERE asset_id = ?", {assetId}, "the delete of the document versions");
}

TextVersionOutcome run(sqlite3* db, const Context& context, const TextVersionRequest& request) {
    // No exception leaves the operation: the caller always gets one outcome.
    try {
        return dispatch(db, context, request);
    } catch (const Refusal& refusal) {
        return refused(refusal.error);
    } catch (const std::exception& error) {
        return refused(wire::WireError::make(ErrorCode::Internal, request.method + " failed: " + error.what()));
    } catch (...) {
        return refused(wire::WireError::make(ErrorCode::Internal, request.method + " failed"));
    }
}

} // namespace textversions

Result<std::unique_ptr<TextVersionStore>> TextVersionStore::open(Options options) {
    std::string error;
    auto db = store::openDb(options.database, false, &error);
    if (!db) return Error{Errc::Internal, "the text version store did not open the database: " + error, {}};
    // A reader of another process can hold the database for a moment.
    (void)sqlite3_busy_timeout(db.get(), 30000);
    (void)savesql::exec(db.get(), "PRAGMA journal_mode = WAL");
    (void)savesql::exec(db.get(), "PRAGMA synchronous = NORMAL");
    auto worker = std::make_unique<store::Worker>(std::move(db));
    return std::make_unique<TextVersionStore>(std::move(options), std::move(worker));
}

TextVersionStore::TextVersionStore(Options options, std::unique_ptr<store::Worker> worker)
    : m_options(std::move(options)), m_worker(std::move(worker)) {}

std::string TextVersionStore::keyOf(const nlohmann::json& params) { return "asset:" + store::stringOf(params, "id"); }

void TextVersionStore::submit(TextVersionRequest request, std::function<void(TextVersionOutcome)> done) {
    // The job holds values and the shared root set, never this object (rule 12).
    m_worker->post([request = std::move(request), done = std::move(done), database = m_options.database, roots = m_options.roots](sqlite3* db) {
        textversions::Context context;
        context.database = database;
        if (roots) context.roots = *roots->snapshot().folders;
        done(textversions::run(db, context, request));
    });
}

ShutdownStatus TextVersionStore::shutdown(std::chrono::steady_clock::time_point deadline) { return m_worker->shutdown(deadline); }

} // namespace nodetool::daemon::server
