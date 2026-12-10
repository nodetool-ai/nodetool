#include "version_store.h"

#include "save_json.h"
#include "save_kinds.h"
#include "save_store.h"

#include "nodetool/daemon/transport.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <limits>
#include <utility>

namespace nodetool::daemon::server {
namespace {

using savejson::Ordered;
using savekinds::Kind;
using savekinds::KindInfo;
using savesql::Transaction;
using store::Json;
using store::Refusal;
using store::Row;
using store::Scope;
using store::Statement;
using versions::Context;
using wire::ErrorCode;

constexpr std::string_view kGet = "documents.version";
constexpr std::string_view kCreate = "documents.createVersion";
constexpr std::string_view kRename = "documents.renameVersion";
constexpr std::string_view kDelete = "documents.deleteVersion";
constexpr std::string_view kRestore = "documents.restoreVersion";
constexpr std::array kMethods{kGet, kCreate, kRename, kDelete, kRestore};

// The version table of one document kind. Static data.
struct VersionTable {
    Kind kind;
    std::string_view table;
    std::string_view column;   // the id of the document
    std::string_view content;  // the copy of the document
    bool named;                // the table has `name` and `save_type`
    std::string_view missing;  // the message of the server for a version that does not exist
};

constexpr std::array<VersionTable, 5> kTables{{
    {Kind::Workflow, "nodetool_workflow_versions", "workflow_id", "graph", true, "Version not found"},
    {Kind::Timeline, "timeline_sequence_versions", "timeline_id", "document", true, "Timeline version not found"},
    {Kind::Sketch, "image_document_versions", "image_document_id", "document", true, "Sketch version not found"},
    {Kind::JsScript, "js_script_versions", "js_script_id", "document", true, "JS script version not found"},
    {Kind::Application, "application_versions", "application_id", "document", false, "Application version not found"},
}};

std::string text(const Row& row, std::string_view column) { return savesql::textOf(row, column); }

Refusal busy() { return store::refuse(ErrorCode::Busy, "the database is busy"); }

Refusal sqlError(sqlite3* db, const std::string& what) { return store::refuse(ErrorCode::Internal, what + ": " + sqlite3_errmsg(db)); }

// The length of UTF-8 text in UTF-16 code units, as `String.length` counts it.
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

// ---- the request -----------------------------------------------------------

// The document of a request: its kind, its version table and its stored row.
struct Target {
    const KindInfo* kind = nullptr;
    const VersionTable* table = nullptr;
    Row document;
    std::string id;  // the full id
};

const VersionTable* tableOf(Kind kind) noexcept {
    const auto it = std::find_if(kTables.begin(), kTables.end(), [kind](const VersionTable& table) { return table.kind == kind; });
    return it == kTables.end() ? nullptr : &*it;
}

Scope scopeOf(const VersionRequest& request) {
    Scope scope = Scope::of(request.params);
    if (!scope.valid) throw store::invalidScope();
    return scope;
}

// `params.kind`: a kind that keeps versions.
std::pair<const KindInfo*, const VersionTable*> kindOf(const VersionRequest& request) {
    const std::string name = store::stringOf(request.params, "kind");
    const KindInfo* kind = savekinds::findKind(name);
    if (kind == nullptr) throw store::refuse(ErrorCode::Validation, "unknown document kind " + name);
    const VersionTable* table = tableOf(kind->kind);
    if (table == nullptr) throw store::refuse(ErrorCode::Unsupported, "a " + name + " keeps no versions", {{"capability", nullptr}});
    return {kind, table};
}

// The owner's document inside the scope (D2, 5.4): by the full id, or by a 12-character prefix with one match.
Target requireDocument(sqlite3* db, const VersionRequest& request, const Scope& scope) {
    Target target;
    std::tie(target.kind, target.table) = kindOf(request);
    const std::string id = store::stringOf(request.params, "id");
    if (id.empty()) throw store::refuse(ErrorCode::Validation, request.method + " needs an id");
    auto found = store::findOwned(db, std::string(target.kind->table), request.userId, id);
    if (found.refusal) throw std::move(*found.refusal);
    if (!found.row) throw store::refuse(ErrorCode::NotFound, std::string(target.kind->notFound));
    if (!scope.covers(request.userId, text(*found.row, "project_id"))) {
        throw store::refuse(ErrorCode::GrantDenied, "the document is in a project outside the granted scope");
    }
    target.document = std::move(*found.row);
    target.id = text(target.document, "id");
    return target;
}

// `params.version`: an integer from 1.
std::int64_t versionParam(const VersionRequest& request) {
    const auto it = request.params.find("version");
    if (it != request.params.end() && it->is_number()) {
        const double value = it->get<double>();
        if (std::floor(value) == value && value >= 1 && value <= static_cast<double>(std::numeric_limits<std::int32_t>::max())) {
            return static_cast<std::int64_t>(value);
        }
    }
    throw store::refuse(ErrorCode::Validation, request.method + " needs a version number from 1");
}

// `params.<key>`: absent, null or a string. Nullopt: absent or null. `limit` 0: no limit.
std::optional<std::string> textParam(const VersionRequest& request, const char* key, std::size_t limit) {
    const auto it = request.params.find(key);
    if (it == request.params.end() || it->is_null()) return std::nullopt;
    if (!it->is_string()) throw store::refuse(ErrorCode::Validation, std::string(key) + " must be a string");
    if (limit != 0 && utf16Length(it->get_ref<const std::string&>()) > limit) {
        throw store::refuse(ErrorCode::Validation, std::string(key) + " must be a string of at most " + std::to_string(limit) + " characters");
    }
    return it->get<std::string>();
}

// An application version is a release: publish and release of the server
// write it, with pinned workflow versions and derived capabilities. The
// daemon has neither, so it reads a release and writes none.
void requireEditable(const Target& target, const VersionRequest& request) {
    if (target.table->named) return;
    throw store::refuse(ErrorCode::Unsupported,
                        request.method + " does not serve the kind application: a release is written by publish and release of the server",
                        {{"capability", nullptr}});
}

// ---- the version rows ------------------------------------------------------

// The condition and the values of one version of the document. A release of an
// application may hold no user: the owner of the document was checked (read_store, versions.list).
std::string ownedVersion(const Target& target, const std::string& userId, std::vector<std::string>& values) {
    values.push_back(target.id);
    values.push_back(userId);
    return std::string(target.table->column) + " = ? AND " + (target.table->named ? "user_id = ?" : "(user_id = ? OR user_id IS NULL)");
}

std::optional<Row> findVersion(sqlite3* db, const Target& target, const std::string& userId, std::int64_t version) {
    std::vector<std::string> values;
    const std::string where = ownedVersion(target, userId, values);
    Statement query(db, "SELECT * FROM " + std::string(target.table->table) + " WHERE " + where + " AND version = ? LIMIT 1");
    for (const auto& value : values) query.text(value);
    if (query.integer(version).row()) return query.all();
    store::requireOk(db, query, "the read of the version");
    return std::nullopt;
}

Row requireVersion(sqlite3* db, const Target& target, const std::string& userId, std::int64_t version) {
    auto row = findVersion(db, target, userId, version);
    if (!row) throw store::refuse(ErrorCode::NotFound, std::string(target.table->missing));
    return std::move(*row);
}

// A version as documents.versions lists it: the row without the copy of the document.
Json shown(const Target& target, const Row& row) {
    Json item = store::rowJson(row, {"autosave_metadata", "capabilities"},
                               target.table->named ? std::initializer_list<std::string_view>{} : std::initializer_list<std::string_view>{"released"});
    item.erase("document");
    item.erase("graph");
    item.erase("workflow_graphs");
    return item;
}

// The JSON of a column of a version. A row whose text does not parse is corrupt.
Ordered parsedColumn(const Row& row, std::string_view column) {
    Ordered value = Ordered::parse(text(row, column), nullptr, false);
    if (value.is_discarded() || !value.is_object()) {
        throw store::refuse(ErrorCode::Corrupt, "version " + text(row, "version") + " is not readable: its " + std::string(column) + " is not a JSON object");
    }
    return value;
}

// ---- the operations --------------------------------------------------------

VersionOutcome getOf(sqlite3* db, const VersionRequest& request) {
    const std::int64_t number = versionParam(request);
    const Target target = requireDocument(db, request, scopeOf(request));
    const Row row = requireVersion(db, target, request.userId, number);
    Ordered body = Ordered(shown(target, row));
    body[std::string(target.table->content)] = parsedColumn(row, target.table->content);
    // A release also holds the graphs it runs.
    if (!target.table->named) body["workflow_graphs"] = parsedColumn(row, "workflow_graphs");
    VersionOutcome out;
    out.payload = body.dump();
    return out;
}

// The body of the `versions.create` routes: the stored document as a manual version.
VersionOutcome createVersion(sqlite3* db, const VersionRequest& request) {
    const auto [kind, table] = kindOf(request);
    const bool workflow = kind->kind == Kind::Workflow;
    // The schema of a workflow version gives its name no limit.
    const auto name = textParam(request, "name", workflow ? 0 : versions::kMaxNameLength);
    const auto description = workflow ? textParam(request, "description", 0) : std::nullopt;
    const Scope scope = scopeOf(request);
    Transaction transaction(db);
    if (!transaction.open()) throw busy();
    const Target target = requireDocument(db, request, scope);
    requireEditable(target, request);
    const Row& stored = target.document;
    std::int64_t number = 1;
    {
        Statement next(db, "SELECT COALESCE(MAX(version), 0) + 1 AS next FROM " + std::string(table->table) + " WHERE " + std::string(table->column) + " = ?");
        if (next.text(target.id).row()) number = savesql::integerOf(next.all(), "next");
        else store::requireOk(db, next, "the read of the newest version");
    }
    const savesql::Cell nameCell = name ? savesql::Cell(*name) : savesql::Cell(nullptr);
    std::vector<std::pair<std::string, savesql::Cell>> cells{
        {"id", transport::randomHex32()}, {std::string(table->column), target.id}, {"user_id", text(stored, "user_id")},
        {"name", nameCell},               {"version", number},                     {"save_type", std::string("manual")},
        {"created_at", store::nowIso()}};
    const auto copy = [&](std::initializer_list<const char*> columns) {
        for (const char* column : columns) cells.emplace_back(column, savesql::cellOf(stored, column));
    };
    switch (kind->kind) {
    case Kind::Workflow:
        cells.emplace_back("description", description ? savesql::Cell(*description) : savesql::Cell(nullptr));
        copy({"graph"});
        break;
    case Kind::Timeline: copy({"fps", "width", "height", "duration_ms", "document"}); break;
    case Kind::Sketch: copy({"width", "height", "background_color", "document"}); break;
    default: copy({"document"}); break;
    }
    std::string columns;
    std::string marks;
    for (const auto& [column, value] : cells) {
        columns += (columns.empty() ? "" : ", ") + column;
        marks += marks.empty() ? "?" : ", ?";
    }
    {
        Statement insert(db, "INSERT INTO " + std::string(table->table) + " (" + columns + ") VALUES (" + marks + ")");
        for (const auto& [column, value] : cells) insert.cell(value);
        if (!insert.done()) throw sqlError(db, "the version was not written");
    }
    const Row written = requireVersion(db, target, request.userId, number);
    if (!transaction.commit()) throw store::refuse(ErrorCode::Internal, "the version was not committed");
    VersionOutcome out;
    out.result = {{"version", shown(target, written)}};
    return out;
}

// No procedure of the server renames a version of these kinds. The rule is
// the one of assets.renameTextVersion: a null or blank name clears it.
VersionOutcome renameVersion(sqlite3* db, const VersionRequest& request) {
    const std::int64_t number = versionParam(request);
    auto name = textParam(request, "name", versions::kMaxNameLength);
    if (name) {
        *name = trimmed(*name);
        if (name->empty()) name.reset();
    }
    const Scope scope = scopeOf(request);
    Transaction transaction(db);
    if (!transaction.open()) throw busy();
    const Target target = requireDocument(db, request, scope);
    requireEditable(target, request);
    const Row found = requireVersion(db, target, request.userId, number);
    {
        Statement update(db, "UPDATE " + std::string(target.table->table) + " SET name = ? WHERE id = ?");
        update.cell(name ? savesql::Cell(*name) : savesql::Cell(nullptr)).text(text(found, "id"));
        if (!update.done()) throw sqlError(db, "the version was not renamed");
    }
    const Row written = requireVersion(db, target, request.userId, number);
    if (!transaction.commit()) throw store::refuse(ErrorCode::Internal, "the rename of the version was not committed");
    VersionOutcome out;
    out.result = {{"version", shown(target, written)}};
    return out;
}

// The body of the `versions.delete` routes: any version of the owner, of every save type.
VersionOutcome deleteVersion(sqlite3* db, const VersionRequest& request) {
    const Scope scope = scopeOf(request);
    Transaction transaction(db);
    if (!transaction.open()) throw busy();
    const Target target = requireDocument(db, request, scope);
    requireEditable(target, request);
    std::optional<Row> found;
    // The route of a workflow names the row by its id (`version_id`).
    if (const std::string versionId = store::stringOf(request.params, "versionId"); !versionId.empty()) {
        std::vector<std::string> values;
        const std::string where = ownedVersion(target, request.userId, values);
        Statement query(db, "SELECT * FROM " + std::string(target.table->table) + " WHERE " + where + " AND id = ? LIMIT 1");
        for (const auto& value : values) query.text(value);
        if (query.text(versionId).row()) found = query.all();
        else store::requireOk(db, query, "the read of the version");
        if (!found) throw store::refuse(ErrorCode::NotFound, std::string(target.table->missing));
    } else {
        found = requireVersion(db, target, request.userId, versionParam(request));
    }
    {
        Statement remove(db, "DELETE FROM " + std::string(target.table->table) + " WHERE id = ?");
        if (!remove.text(text(*found, "id")).done()) throw sqlError(db, "the version was not deleted");
    }
    if (!transaction.commit()) throw store::refuse(ErrorCode::Internal, "the delete of the version was not committed");
    VersionOutcome out;
    out.result = {{"deletedVersion", savesql::integerOf(*found, "version")}};
    return out;
}

Ordered numberOf(const savesql::Cell& cell) {
    if (const auto* integer = std::get_if<std::int64_t>(&cell)) return *integer;
    if (const auto* real = std::get_if<double>(&cell)) return *real;
    return nullptr;
}

// The save input that writes what the `versions.restore` route of the kind writes.
Ordered restoreBody(const Target& target, const Row& version) {
    Ordered body = Ordered::object();
    switch (target.kind->kind) {
    case Kind::Workflow: body["graph"] = parsedColumn(version, "graph"); break;
    case Kind::Timeline:
        body["document"] = parsedColumn(version, "document");
        body["fps"] = numberOf(savesql::cellOf(version, "fps"));
        body["width"] = numberOf(savesql::cellOf(version, "width"));
        body["height"] = numberOf(savesql::cellOf(version, "height"));
        body["durationMs"] = numberOf(savesql::cellOf(version, "duration_ms"));
        break;
    case Kind::Sketch:
        body["document"] = parsedColumn(version, "document");
        body["width"] = numberOf(savesql::cellOf(version, "width"));
        body["height"] = numberOf(savesql::cellOf(version, "height"));
        body["backgroundColor"] = text(version, "background_color");
        break;
    default: body["document"] = parsedColumn(version, "document"); break;
    }
    return body;
}

// A restore is a save of the content of the version on the stored revision
// (daemon-native-store.md, "Save flow"): the structure check, the scope, the
// compare-and-set, the schema version, the writer, the snapshot, the
// reference sets (D1), the project file and the change event are the save's.
// The save keeps the revision it replaces as "Before restore to v<N>".
VersionOutcome restoreVersion(sqlite3* db, const Context& context, const VersionRequest& request) {
    const std::int64_t number = versionParam(request);
    const Scope scope = scopeOf(request);
    const Target target = requireDocument(db, request, scope);
    requireEditable(target, request);
    const Row version = requireVersion(db, target, request.userId, number);

    SaveRequest save;
    save.userId = request.userId;
    save.kind = std::string(target.kind->wireName);
    save.id = target.id;
    // The stored revision. No write runs between this read and the save: the scheduler holds the one write token (D12).
    save.baseUpdatedAt = text(target.document, "updated_at");
    save.editingInstance = request.editingInstance;
    save.payload = savejson::stringify(restoreBody(target, version));
    save.scopeAll = scope.all;
    save.scopeProjects = scope.projects;
    save.restoreOf = number;
    saves::Context saving;
    saving.database = context.database;
    saving.roots = context.roots;
    SaveOutcome saved = saves::run(db, saving, save);

    VersionOutcome out;
    if (saved.error) {
        out.error = std::move(saved.error);
        return out;
    }
    Json afterCommit = Json::array();
    for (const auto& report : saved.afterCommit) afterCommit.push_back({{"step", report.step}, {"message", report.message}});
    out.result = {{"restoredVersion", number},
                  {"revision", {{"updatedAt", saved.updatedAt}, {"schemaVersion", saved.schemaVersion}}},
                  {"projectId", saved.projectId},
                  {"afterCommit", std::move(afterCommit)}};
    out.events = std::move(saved.events);
    return out;
}

VersionOutcome dispatch(sqlite3* db, const Context& context, const VersionRequest& request) {
    if (!request.params.is_object()) throw store::refuse(ErrorCode::Validation, request.method + " needs an object of params");
    if (request.method == kGet) return getOf(db, request);
    if (request.method == kCreate) return createVersion(db, request);
    if (request.method == kRename) return renameVersion(db, request);
    if (request.method == kDelete) return deleteVersion(db, request);
    if (request.method == kRestore) return restoreVersion(db, context, request);
    throw store::refuse(ErrorCode::Unsupported, "unknown method " + request.method, {{"capability", nullptr}});
}

VersionOutcome refused(wire::WireError error) {
    VersionOutcome out;
    out.error = std::move(error);
    return out;
}

} // namespace

namespace versions {

bool serves(std::string_view method) noexcept { return std::find(kMethods.begin(), kMethods.end(), method) != kMethods.end(); }
bool answersPayload(std::string_view method) noexcept { return method == kGet; }

VersionOutcome run(sqlite3* db, const Context& context, const VersionRequest& request) {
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

} // namespace versions

Result<std::unique_ptr<VersionStore>> VersionStore::open(Options options) {
    std::string error;
    auto db = store::openDb(options.database, false, &error);
    if (!db) return Error{Errc::Internal, "the version store did not open the database: " + error, {}};
    // A reader of another process can hold the database for a moment.
    (void)sqlite3_busy_timeout(db.get(), 30000);
    auto worker = std::make_unique<store::Worker>(std::move(db));
    return std::make_unique<VersionStore>(std::move(options), std::move(worker));
}

VersionStore::VersionStore(Options options, std::unique_ptr<store::Worker> worker) : m_options(std::move(options)), m_worker(std::move(worker)) {}

std::string VersionStore::keyOf(const nlohmann::json& params) { return store::stringOf(params, "kind") + ":" + store::stringOf(params, "id"); }

void VersionStore::submit(VersionRequest request, std::function<void(VersionOutcome)> done) {
    // The job holds values and the shared root set, never this object (rule 12).
    m_worker->post([request = std::move(request), done = std::move(done), database = m_options.database, roots = m_options.roots](sqlite3* db) {
        versions::Context context;
        context.database = database;
        if (roots) context.roots = *roots->snapshot().folders;
        done(versions::run(db, context, request));
    });
}

ShutdownStatus VersionStore::shutdown(std::chrono::steady_clock::time_point deadline) { return m_worker->shutdown(deadline); }

} // namespace nodetool::daemon::server
