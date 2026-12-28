#include "row_generic.h"

#include "row_descriptors.generated.h"
#include "save_json.h"
#include "save_sql.h"

#include <algorithm>
#include <array>
#include <charconv>
#include <cmath>
#include <cstdint>
#include <functional>
#include <iterator>
#include <limits>
#include <utility>
#include <vector>

namespace nodetool::daemon::server::rowgeneric {
namespace {

using savejson::Ordered;
using savesql::Cell;
using savesql::Row;
using savesql::Statement;
using store::Json;
using store::Refusal;
using wire::ErrorCode;
using enum ColumnType;

// ---- descriptors -----------------------------------------------------------
// Generated from the Drizzle schema by scripts/generate-daemon-rows.mjs. A
// column that a migrated table does not have would fail every statement of
// its kind.
using generated::kDescriptors;

// The bounds of one request.
constexpr std::size_t kMaxOps = 256;
constexpr std::size_t kMaxFilters = 32;
constexpr std::size_t kMaxInValues = 1000;
constexpr std::int64_t kDefaultLimit = 50;
constexpr std::int64_t kMaxLimit = 1000;
// The longest value of a short text column, in bytes.
constexpr std::size_t kMaxShortText = 256;
constexpr std::size_t kMaxCursorBytes = std::size_t{32} * 1024U;
// The write count of a row (contract B): a put stores 0 and each patch adds 1.
// The daemon keeps it, so a put or a set that names it is refused.
constexpr std::string_view kRowVersion = "row_version";

// A short text column or a number column: the ones `order` takes.
constexpr bool orderable(const Column& column) noexcept {
    return column.shortText || column.type == Integer || column.type == Real || column.type == Boolean;
}

// The longest cursor of `d` over rows that the daemon wrote: the value of each
// orderable column once, then the id. A short text takes at most 6 bytes for
// each byte (\u001f), and a number at most 24 (-1.7976931348623157e+308).
constexpr std::size_t cursorBound(const Descriptor& d) noexcept {
    constexpr std::size_t text = 2 + (6 * kMaxShortText);
    constexpr std::size_t number = 24;
    std::size_t bytes = 2 + text;
    for (const Column& column : d.columns) {
        if (orderable(column)) bytes += 1 + (column.shortText ? text : number);
    }
    return bytes;
}
static_assert(std::ranges::all_of(kDescriptors, [](const Descriptor& d) { return cursorBound(d) <= kMaxCursorBytes; }),
              "a cursor over rows that the daemon wrote fits kMaxCursorBytes");

// ---- values ----------------------------------------------------------------

Refusal invalid(std::string message, Json data = nullptr) { return store::refuse(ErrorCode::Validation, std::move(message), std::move(data)); }

const Column* columnOf(const Descriptor& d, std::string_view name) noexcept {
    const auto it = std::find_if(d.columns.begin(), d.columns.end(), [name](const Column& column) { return column.name == name; });
    return it == d.columns.end() ? nullptr : &*it;
}

// The index of the column `name`, which `d` declares.
std::size_t indexOf(const Descriptor& d, std::string_view name) noexcept {
    const auto it = std::find_if(d.columns.begin(), d.columns.end(), [name](const Column& column) { return column.name == name; });
    return static_cast<std::size_t>(std::distance(d.columns.begin(), it));
}

std::string_view typeName(ColumnType type) noexcept {
    switch (type) {
    case Text: return "a string";
    case Integer: return "an integer";
    case Real: return "a number";
    case Boolean: return "true or false";
    case JsonText: return "a JSON value";
    }
    return "a value";
}

// The cell that stores `value` in `column`. JSON null is NULL. Nullopt: the value does not fit the column.
std::optional<Cell> cellOf(const Column& column, const Ordered& value) {
    if (value.is_null()) return Cell(nullptr);
    switch (column.type) {
    case Text:
        if (value.is_string()) return Cell(value.get<std::string>());
        break;
    case Integer:
        if (value.is_number_unsigned() && value.get<std::uint64_t>() > static_cast<std::uint64_t>(std::numeric_limits<std::int64_t>::max())) break;
        if (value.is_number_integer()) return Cell(value.get<std::int64_t>());
        break;
    case Real:
        if (value.is_number()) return Cell(value.get<double>());
        break;
    case Boolean:
        if (value.is_boolean()) return Cell(static_cast<std::int64_t>(value.get<bool>() ? 1 : 0));
        break;
    case JsonText: return Cell(savejson::stringifyExact(value));
    }
    return std::nullopt;
}

// The checked cell of `value` for `column`, or the refusal that names `where`.
Cell checkedCell(const Column& column, const Ordered& value, std::string_view where, bool allowNull) {
    auto cell = cellOf(column, value);
    if (!cell) throw invalid(std::string(where) + "." + std::string(column.name) + " must be " + std::string(typeName(column.type)));
    if (!allowNull && std::holds_alternative<std::nullptr_t>(*cell)) {
        throw invalid(std::string(where) + "." + std::string(column.name) + " cannot be null");
    }
    return std::move(*cell);
}

// The checked cell that a write stores in `column`. A short text column takes at most kMaxShortText bytes.
Cell storedCell(const Column& column, const Ordered& value, std::string_view where, bool allowNull) {
    Cell cell = checkedCell(column, value, where, allowNull);
    if (const auto* text = std::get_if<std::string>(&cell); text != nullptr && column.shortText && text->size() > kMaxShortText) {
        throw invalid(std::string(where) + "." + std::string(column.name) + " must be at most " + std::to_string(kMaxShortText) + " bytes");
    }
    return cell;
}

Cell fallbackCell(const Column& column) {
    const std::string_view text = column.fallback.value_or(std::string_view());
    if (column.type == Text) return Cell(std::string(text));
    std::int64_t number = 0;
    (void)std::from_chars(text.data(), text.data() + text.size(), number);
    return Cell(number);
}

bool isNull(const Cell& cell) noexcept { return std::holds_alternative<std::nullptr_t>(cell); }

// The wire value of a stored cell: a Boolean as true or false, a JSON column parsed.
Json valueOf(const Column& column, const Cell& cell) {
    if (isNull(cell)) return nullptr;
    if (column.type == Boolean) {
        if (const auto* number = std::get_if<std::int64_t>(&cell)) return *number != 0;
        if (const auto* real = std::get_if<double>(&cell)) return *real != 0;
    }
    if (column.type == JsonText) {
        const auto* text = std::get_if<std::string>(&cell);
        Json parsed = text != nullptr ? Json::parse(*text, nullptr, false) : Json();
        if (parsed.is_discarded()) throw store::refuse(ErrorCode::Corrupt, "the stored " + std::string(column.name) + " is no JSON text");
        return parsed;
    }
    return store::cellJson(cell);
}

// SQLite's equality of two cells, with an integer and a real equal when their numbers are.
bool sameCell(const Cell& stored, const Cell& expected) {
    if (isNull(stored) || isNull(expected)) return isNull(stored) && isNull(expected);
    const auto* storedText = std::get_if<std::string>(&stored);
    const auto* expectedText = std::get_if<std::string>(&expected);
    if (storedText != nullptr || expectedText != nullptr) return storedText != nullptr && expectedText != nullptr && *storedText == *expectedText;
    const auto* a = std::get_if<std::int64_t>(&stored);
    const auto* b = std::get_if<std::int64_t>(&expected);
    if (a != nullptr && b != nullptr) return *a == *b;
    const double left = a != nullptr ? static_cast<double>(*a) : std::get<double>(stored);
    const double right = b != nullptr ? static_cast<double>(*b) : std::get<double>(expected);
    return left == right;
}

bool isFullId(std::string_view id) noexcept {
    return id.size() == 32 && std::all_of(id.begin(), id.end(), [](char c) { return (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'); });
}

std::string textMember(const Ordered& object, const char* key) {
    const auto it = object.find(key);
    return it != object.end() && it->is_string() ? it->get<std::string>() : std::string();
}

const Descriptor& kindOf(const Ordered& object, std::string_view where, const DescriptorRegistry* registry = nullptr,
                         std::optional<RowOperation> op = std::nullopt) {
    const std::string kind = textMember(object, "kind");
    if (registry != nullptr) {
        const TableDescriptor* rt = registry->findByKind(kind);
        if (rt == nullptr) throw invalid(std::string(where) + ".kind is not enabled in descriptors.json: " + kind);
        if (op && !rt->allows(*op)) {
            throw store::refuse(ErrorCode::GrantDenied, "descriptors.json does not permit this operation on " + kind);
        }
    }
    const Descriptor* d = descriptor(kind);
    if (d == nullptr) throw invalid(std::string(where) + ".kind names no row kind of rows.generic.v1: " + kind);
    return *d;
}

// ---- visible rows ----------------------------------------------------------

// A SQL condition with its values in the order of their marks. A value.
struct Fragment {
    std::string sql;
    std::vector<Cell> values;

    void add(const std::string& condition, std::vector<Cell> bound = {}) {
        sql += (sql.empty() ? "" : " AND ") + condition;
        for (auto& value : bound) values.push_back(std::move(value));
    }
};

// A mark for each column of a descriptor, in its order. Empty: every column.
using Columns = std::vector<bool>;

bool keeps(const Columns& keep, std::size_t index) noexcept { return keep.empty() || keep[index]; }

std::string selectList(const Descriptor& d, const Columns& keep = {}) {
    std::string out;
    for (std::size_t i = 0; i < d.columns.size(); ++i) {
        if (keeps(keep, i)) out += (out.empty() ? "t." : ", t.") + std::string(d.columns[i].name) + " AS " + std::string(d.columns[i].name);
    }
    return out;
}

// The column that holds the project of a row: its own for a prediction, its prediction's for a child.
std::string projectColumn(const Descriptor& d) { return d.child ? "p.project_id" : "t.project_id"; }

// The links of `d` hold: its sibling names a row of the same generation, whose own links hold.
std::string linkCondition(const Descriptor& d, const std::string& alias, int depth) {
    if (d.link.empty()) return {};
    const Descriptor& parent = *descriptor(d.linkKind);
    const std::string inner = "l" + std::to_string(depth);
    std::string sql = "EXISTS (SELECT 1 FROM " + std::string(parent.table) + " " + inner + " WHERE " + inner + ".id = " + alias + "." +
                      std::string(d.link) + " AND " + inner + ".generation_id = " + alias + ".generation_id";
    if (const std::string deeper = linkCondition(parent, inner, depth + 1); !deeper.empty()) sql += " AND " + deeper;
    return sql + ")";
}

// FROM and the base WHERE of every read of `d`: the rows `userId` owns, with intact links (D2).
std::string fromOf(const Descriptor& d) {
    std::string from = " FROM " + std::string(d.table) + " t";
    if (d.child) from += " JOIN nodetool_predictions p ON p.id = t.generation_id";
    return from;
}

Fragment ownedCondition(const Descriptor& d, const std::string& userId) {
    Fragment where;
    where.add(d.child ? "p.user_id = ?" : "t.user_id = ?", {Cell(userId)});
    if (const std::string links = linkCondition(d, "t", 1); !links.empty()) where.add(links);
    return where;
}

// The rows a limited scope covers (5.4): a loose prediction is in its owner's Personal project.
std::string scopeCondition(const std::string& column, const std::string& userId, const store::Scope& scope, std::vector<Cell>& values) {
    std::string sql;
    for (const auto& project : scope.projects) {
        std::vector<std::string> bound;
        sql += (sql.empty() ? "" : " OR ") + store::projectCondition(column, userId, project, bound);
        for (auto& value : bound) values.emplace_back(std::move(value));
    }
    return sql.empty() ? "0" : "(" + sql + ")";
}

std::vector<Row> query(sqlite3* db, const std::string& sql, const std::vector<Cell>& values, std::string_view what) {
    Statement statement(db, sql);
    for (const auto& value : values) statement.cell(value);
    std::vector<Row> rows;
    while (statement.row()) rows.push_back(statement.all());
    // An SQL error is a failed read, never a short answer.
    store::requireOk(db, statement, what);
    return rows;
}

// One row of `d` that the owner has, with its project. Nullopt: no such row, another owner's, or broken links.
struct Loaded {
    Row row;
    std::string projectId;
};

std::optional<Loaded> load(sqlite3* db, const Descriptor& d, const std::string& userId, const std::string& id) {
    Fragment where = ownedCondition(d, userId);
    where.add("t.id = ?", {Cell(id)});
    auto rows = query(db, "SELECT " + selectList(d) + ", " + projectColumn(d) + " AS scope_project" + fromOf(d) + " WHERE " + where.sql,
                      where.values, "the read of the " + std::string(d.kind));
    if (rows.empty()) return std::nullopt;
    Loaded loaded{std::move(rows.front()), {}};
    loaded.projectId = savesql::textOf(loaded.row, "scope_project");
    return loaded;
}

Json rowJson(const Descriptor& d, const Row& row, const Columns& keep = {}) {
    Json out = Json::object();
    for (std::size_t i = 0; i < d.columns.size(); ++i) {
        const Column& column = d.columns[i];
        if (keeps(keep, i)) out[std::string(column.name)] = valueOf(column, savesql::cellOf(row, column.name));
    }
    return out;
}

void requireScope(const store::Scope& scope, const std::string& userId, const std::string& projectId, std::string_view what) {
    if (scope.covers(userId, projectId)) return;
    throw store::refuse(ErrorCode::GrantDenied, std::string(what) + " is in a project outside the granted scope");
}

// True when `id` names a row of `d` that `userId` owns, with intact links and inside the scope.
bool canSee(sqlite3* db, const Descriptor& d, const std::string& userId, const store::Scope& scope, const std::string& id) {
    const auto loaded = load(db, d, userId, id);
    return loaded && scope.covers(userId, loaded->projectId);
}

// The row the caller may change or check: owned, linked and inside the scope.
Loaded visible(sqlite3* db, const Descriptor& d, const std::string& userId, const store::Scope& scope, const std::string& id) {
    auto loaded = load(db, d, userId, id);
    if (!loaded) throw store::refuse(ErrorCode::NotFound, std::string(d.kind) + " " + id + " not found");
    requireScope(scope, userId, loaded->projectId, "the " + std::string(d.kind));
    return std::move(*loaded);
}

// ---- writes ----------------------------------------------------------------

// One write on its way through the store. The references outlive the call.
struct Call {
    sqlite3* db;
    const std::string& userId;
    const store::Scope& scope;
    const DescriptorRegistry* registry = nullptr;
};

// SQLite builds its extended result codes with a shift of a signed int.
constexpr int kPrimaryKeyFailed = SQLITE_CONSTRAINT_PRIMARYKEY; // NOLINT(bugprone-signed-bitwise): the SQLite macro
constexpr int kUniqueFailed = SQLITE_CONSTRAINT_UNIQUE;         // NOLINT(bugprone-signed-bitwise): the SQLite macro

// The id of the visible row that holds the values of a unique index, from the columns of the index. Nullopt: none.
using FindExisting = std::function<std::optional<std::string>(const std::vector<std::string>& columns)>;

// A SQLite constraint failure of a write: the refusal the client acts on. A
// unique index answers `conflict` with its columns, and with `current.id` when
// `find` names the row that holds the values.
[[noreturn]] void refuseStatement(sqlite3* db, std::string_view what, const FindExisting& find = {}) {
    const int code = sqlite3_extended_errcode(db);
    const std::string message = sqlite3_errmsg(db);
    if (code == kPrimaryKeyFailed || code == kUniqueFailed) {
        // "UNIQUE constraint failed: table.a, table.b": the columns of the index.
        std::vector<std::string> columns;
        const auto colon = message.find(": ");
        std::string_view rest = colon == std::string::npos ? std::string_view() : std::string_view(message).substr(colon + 2);
        while (!rest.empty()) {
            const auto comma = rest.find(", ");
            std::string_view name = rest.substr(0, comma);
            if (const auto dot = name.find('.'); dot != std::string_view::npos) name = name.substr(dot + 1);
            columns.emplace_back(name);
            rest = comma == std::string_view::npos ? std::string_view() : rest.substr(comma + 2);
        }
        Json data = {{"unique", columns}};
        if (find) {
            if (auto existing = find(columns)) data["current"] = {{"id", std::move(*existing)}};
        }
        throw store::refuse(ErrorCode::Conflict, std::string(what) + " breaks a unique index", std::move(data));
    }
    throw store::refuse(ErrorCode::Internal, std::string(what) + " failed: " + message);
}

// The FindExisting of a write to `d`. `stored` gives the value that the write
// tried to store in a column. The patched row `self` never holds the values,
// and a row that the caller cannot see stays hidden. A failed statement
// leaves the transaction open, so the read runs in it.
FindExisting holderOf(const Call& call, const Descriptor& d, std::function<Cell(std::string_view)> stored, std::string self = {}) {
    return [&call, &d, stored = std::move(stored), self = std::move(self)](const std::vector<std::string>& columns) -> std::optional<std::string> {
        if (columns.empty()) return std::nullopt;
        std::string condition = "id IS NOT ?";
        std::vector<Cell> values{Cell(self)};
        for (const std::string& name : columns) {
            if (columnOf(d, name) == nullptr) return std::nullopt;
            condition += " AND " + name + " IS ?";
            values.push_back(stored(name));
        }
        const auto rows = query(call.db, "SELECT id FROM " + std::string(d.table) + " WHERE " + condition + " LIMIT 1", values,
                                "the read of the " + std::string(d.kind) + " that holds the index");
        if (rows.empty()) return std::nullopt;
        std::string found = savesql::textOf(rows.front(), "id");
        if (!canSee(call.db, d, call.userId, call.scope, found)) return std::nullopt;
        return found;
    };
}

// The project of a new prediction: loose, the Personal project of the owner, or a live project of the owner.
void requireProject(sqlite3* db, const std::string& userId, const std::string& projectId) {
    if (store::isLoose(projectId) || projectId == "personal:" + userId) return;
    Statement read(db, "SELECT deleted_at FROM projects WHERE id = ? AND user_id = ?");
    if (!read.text(projectId).text(userId).row()) {
        store::requireOk(db, read, "the read of the project");
        throw store::refuse(ErrorCode::NotFound, "project " + projectId + " not found");
    }
    if (savesql::optionalText(read.all(), "deleted_at")) throw invalid("project " + projectId + " has been deleted");
}

Json put(const Call& call, const Ordered& op, std::string_view where) {
    const Descriptor& d = kindOf(op, where, call.registry, RowOperation::Put);
    const auto row = op.find("row");
    if (row == op.end() || !row->is_object()) throw invalid(std::string(where) + ".row must be an object");
    Json unknown = Json::array();
    for (const auto& item : row->items()) {
        if (columnOf(d, item.key()) == nullptr) unknown.push_back(item.key());
    }
    if (!unknown.empty()) throw invalid(std::string(where) + ".row has columns that " + std::string(d.kind) + " does not declare", {{"unknownFields", unknown}});
    if (row->contains(kRowVersion)) throw invalid(std::string(where) + ".row." + std::string(kRowVersion) + " is kept by the daemon");

    const std::string rowWhere = std::string(where) + ".row";
    std::vector<std::pair<const Column*, Cell>> cells;
    for (const Column& column : d.columns) {
        Cell cell = nullptr;
        if (const auto it = row->find(column.name); it != row->end()) cell = storedCell(column, *it, rowWhere, true);
        else if (column.fallback) cell = fallbackCell(column);
        // The owner of a prediction is the session's user.
        if (!d.child && column.name == "user_id") {
            if (!isNull(cell) && std::get<std::string>(cell) != call.userId) {
                throw store::refuse(ErrorCode::GrantDenied, "a prediction belongs to the session's user");
            }
            cell = call.userId;
        }
        if (column.notNull && isNull(cell)) throw invalid(rowWhere + "." + std::string(column.name) + " is required");
        cells.emplace_back(&column, std::move(cell));
    }
    const auto cellNamed = [&cells](std::string_view name) -> const Cell& {
        return std::find_if(cells.begin(), cells.end(), [name](const auto& entry) { return entry.first->name == name; })->second;
    };
    const std::string id = std::get<std::string>(cellNamed("id"));
    if (!isFullId(id)) throw invalid(rowWhere + ".id must be 32 lowercase hexadecimal characters");

    if (!d.child) {
        const Cell& project = cellNamed("project_id");
        const std::string projectId = isNull(project) ? std::string() : std::get<std::string>(project);
        requireScope(call.scope, call.userId, projectId, "the new prediction");
        requireProject(call.db, call.userId, projectId);
    } else {
        const std::string generationId = std::get<std::string>(cellNamed("generation_id"));
        const auto generation = load(call.db, *descriptor("prediction"), call.userId, generationId);
        if (!generation) throw store::refuse(ErrorCode::NotFound, "generation " + generationId + " not found");
        requireScope(call.scope, call.userId, generation->projectId, "the generation");
        if (!d.link.empty()) {
            const std::string linkId = std::get<std::string>(cellNamed(d.link));
            const auto linked = load(call.db, *descriptor(d.linkKind), call.userId, linkId);
            if (!linked || savesql::textOf(linked->row, "generation_id") != generationId) {
                throw invalid(rowWhere + "." + std::string(d.link) + " names no " + std::string(d.linkKind) + " of generation " + generationId,
                              {{"column", std::string(d.link)}});
            }
        }
    }

    bool exists = false;
    {
        Statement taken(call.db, "SELECT 1 FROM " + std::string(d.table) + " WHERE id = ?");
        exists = taken.text(id).row();
        if (!exists) store::requireOk(call.db, taken, "the read of the " + std::string(d.kind));
    }
    if (exists) {
        // `current` confirms the row only to a caller who can see it.
        Json data = {{"id", id}};
        if (canSee(call.db, d, call.userId, call.scope, id)) data["current"] = {{"id", id}};
        throw store::refuse(ErrorCode::Conflict, std::string(d.kind) + " " + id + " exists", std::move(data));
    }
    std::string names;
    std::string marks;
    for (const auto& [column, cell] : cells) {
        names += (names.empty() ? "" : ", ") + std::string(column->name);
        marks += marks.empty() ? "?" : ", ?";
    }
    Statement insert(call.db, "INSERT INTO " + std::string(d.table) + " (" + names + ") VALUES (" + marks + ")");
    for (const auto& [column, cell] : cells) insert.cell(cell);
    if (!insert.done()) refuseStatement(call.db, "the " + std::string(d.kind) + " insert", holderOf(call, d, cellNamed));
    return rowJson(d, visible(call.db, d, call.userId, call.scope, id).row);
}

// patch {kind, id, expect, set}, or the read-only check {kind, id, expect} when `set` is not allowed.
Json patch(const Call& call, const Ordered& op, std::string_view where, bool check) {
    const Descriptor& d = kindOf(op, where, call.registry, check ? RowOperation::Get : RowOperation::Patch);
    const std::string id = textMember(op, "id");
    if (id.empty()) throw invalid(std::string(where) + ".id must be a row id");

    std::vector<std::pair<const Column*, Cell>> expected;
    if (const auto expect = op.find("expect"); expect != op.end() && !expect->is_null()) {
        if (!expect->is_object()) throw invalid(std::string(where) + ".expect must be an object");
        for (const auto& item : expect->items()) {
            const Column* column = columnOf(d, item.key());
            if (column == nullptr) throw invalid(std::string(where) + ".expect names an unknown column " + item.key(), {{"unknownFields", Json::array({item.key()})}});
            if (column->type == JsonText) throw invalid(std::string(where) + ".expect cannot compare the JSON column " + item.key());
            expected.emplace_back(column, checkedCell(*column, item.value(), std::string(where) + ".expect", true));
        }
    }
    std::vector<std::pair<const Column*, Cell>> changes;
    const auto set = op.find("set");
    if (check) {
        if (set != op.end()) throw invalid(std::string(where) + " is a check, which takes no set");
        if (expected.empty()) throw invalid(std::string(where) + ".expect must name at least one column");
    } else {
        if (set == op.end() || !set->is_object() || set->empty()) throw invalid(std::string(where) + ".set must be an object with at least one column");
        for (const auto& item : set->items()) {
            const Column* column = columnOf(d, item.key());
            if (column == nullptr) throw invalid(std::string(where) + ".set names an unknown column " + item.key(), {{"unknownFields", Json::array({item.key()})}});
            if (column->fixed) throw invalid(std::string(where) + ".set cannot change " + item.key());
            if (column->name == kRowVersion) throw invalid(std::string(where) + ".set cannot change " + item.key() + ", which the daemon keeps");
            changes.emplace_back(column, storedCell(*column, item.value(), std::string(where) + ".set", !column->notNull));
        }
    }

    const Loaded loaded = visible(call.db, d, call.userId, call.scope, id);
    const bool same = std::all_of(expected.begin(), expected.end(),
                                  [&](const auto& entry) { return sameCell(savesql::cellOf(loaded.row, entry.first->name), entry.second); });
    if (!same) {
        Json current = Json::object();
        for (const auto& [column, value] : expected) current[std::string(column->name)] = valueOf(*column, savesql::cellOf(loaded.row, column->name));
        throw store::refuse(ErrorCode::Conflict, std::string(d.kind) + " " + id + " does not hold the expected values", {{"current", std::move(current)}});
    }
    if (check) return rowJson(d, loaded.row);

    std::string assignments;
    for (const auto& [column, cell] : changes) assignments += (assignments.empty() ? "" : ", ") + std::string(column->name) + " = ?";
    if (columnOf(d, kRowVersion) != nullptr) assignments += ", " + std::string(kRowVersion) + " = " + std::string(kRowVersion) + " + 1";
    Statement update(call.db, "UPDATE " + std::string(d.table) + " SET " + assignments + " WHERE id = ?");
    for (const auto& [column, cell] : changes) update.cell(cell);
    update.text(savesql::textOf(loaded.row, "id"));
    // The value of a column after the patch: the one of `set`, or the stored one.
    const auto after = [&](std::string_view name) -> Cell {
        const auto change = std::find_if(changes.begin(), changes.end(), [name](const auto& entry) { return entry.first->name == name; });
        return change != changes.end() ? change->second : savesql::cellOf(loaded.row, name);
    };
    if (!update.done()) {
        refuseStatement(call.db, "the " + std::string(d.kind) + " update", holderOf(call, d, after, savesql::textOf(loaded.row, "id")));
    }
    return rowJson(d, visible(call.db, d, call.userId, call.scope, id).row);
}

// Adds the index of the failed operation of a batch to its refusal.
Refusal withIndex(Refusal refusal, std::size_t index) {
    if (!refusal.error.data.is_object()) refusal.error.data = Json::object();
    refusal.error.data["index"] = index;
    return refusal;
}

Json batch(const Call& call, const Ordered& body) {
    const auto ops = body.find("ops");
    if (ops == body.end() || !ops->is_array() || ops->empty() || ops->size() > kMaxOps) {
        throw invalid("ops must be an array of 1 to " + std::to_string(kMaxOps) + " operations");
    }
    Json rows = Json::array();
    for (std::size_t i = 0; i < ops->size(); ++i) {
        const Ordered& op = (*ops)[i];
        const std::string where = "ops[" + std::to_string(i) + "]";
        try {
            if (!op.is_object()) throw invalid(where + " must be an object");
            const std::string verb = textMember(op, "op");
            if (verb == "put") rows.push_back(put(call, op, where));
            else if (verb == "patch") rows.push_back(patch(call, op, where, false));
            else if (verb == "check") rows.push_back(patch(call, op, where, true));
            else throw invalid(where + ".op must be put, patch or check");
        } catch (Refusal& refusal) {
            throw withIndex(std::move(refusal), i);
        }
    }
    return {{"rows", std::move(rows)}};
}

// ---- list ------------------------------------------------------------------

// One key of the order of a page, with the value of the cursor's row.
struct SortKey {
    std::string expression;
    bool descending = false;
    Cell after = nullptr;
};

// The rows after the cursor's row in the order of `keys`, which ends with the id.
// SQLite sorts NULL first in ascending and last in descending order.
Fragment afterCursor(const std::vector<SortKey>& keys, std::size_t index) {
    const SortKey& key = keys[index];
    const std::string& e = key.expression;
    Fragment out;
    if (index + 1 == keys.size()) {
        out.sql = e + (key.descending ? " < ?" : " > ?");
        out.values.push_back(key.after);
        return out;
    }
    const Fragment rest = afterCursor(keys, index + 1);
    if (isNull(key.after)) {
        out.sql = key.descending ? "(" + e + " IS NULL AND " + rest.sql + ")"
                                 : "(" + e + " IS NOT NULL OR (" + e + " IS NULL AND " + rest.sql + "))";
        out.values = rest.values;
        return out;
    }
    out.sql = key.descending ? "(" + e + " < ? OR " + e + " IS NULL OR (" + e + " = ? AND " + rest.sql + "))"
                             : "(" + e + " > ? OR (" + e + " = ? AND " + rest.sql + "))";
    out.values = {key.after, key.after};
    out.values.insert(out.values.end(), rest.values.begin(), rest.values.end());
    return out;
}

// The JSON form of a stored order value in a cursor. A column can hold a value
// of any storage class that another writer stored, so the form follows the cell.
Json cursorValue(const Column& column, const Cell& cell) {
    if (const auto* real = std::get_if<double>(&cell)) {
        // JSON has no infinity: the cursor would read it back as null.
        if (!std::isfinite(*real)) throw store::refuse(ErrorCode::Corrupt, "the stored " + std::string(column.name) + " is not a finite number");
        return *real;
    }
    return store::cellJson(cell);
}

// The cell of a cursor value: each form that cursorValue writes. Nullopt: no such form.
std::optional<Cell> cursorCell(const Json& value) {
    if (value.is_null()) return Cell(nullptr);
    if (value.is_string()) return Cell(value.get<std::string>());
    // An unsigned value above the int64 range would wrap into it.
    if (value.is_number_unsigned() && value.get<std::uint64_t>() > static_cast<std::uint64_t>(std::numeric_limits<std::int64_t>::max())) {
        return std::nullopt;
    }
    if (value.is_number_integer()) return Cell(value.get<std::int64_t>());
    if (value.is_number_float()) return Cell(value.get<double>());
    return std::nullopt;
}

const Column& filterable(const Descriptor& d, const Json& object, std::string_view where) {
    const std::string name = object.is_object() ? store::stringOf(object, "column") : std::string();
    const Column* column = columnOf(d, name);
    if (column == nullptr) throw invalid(std::string(where) + ".column names no column of " + std::string(d.kind) + ": " + name);
    if (column->type == JsonText) throw invalid(std::string(where) + ".column " + name + " is a JSON column, which is not filterable");
    return *column;
}

Cell filterCell(const Column& column, const Json& value, std::string_view where) {
    return checkedCell(column, Ordered::parse(value.dump()), where, false);
}

// A member of the list input. Absent or null: an empty array.
Json listMember(const Json& input, const char* key) {
    const auto it = input.find(key);
    return it == input.end() || it->is_null() ? Json::array() : *it;
}

// ---- runtime descriptor helpers (N1 & N20) ---------------------------------

ColumnType columnTypeOf(DescriptorColumnType type) noexcept {
    switch (type) {
    case DescriptorColumnType::Text: return Text;
    case DescriptorColumnType::Integer: return Integer;
    case DescriptorColumnType::Real: return Real;
    case DescriptorColumnType::Boolean: return Boolean;
    case DescriptorColumnType::JsonText: return JsonText;
    }
    return Text;
}

bool orderableRuntime(const ColumnDescriptor& column) noexcept {
    return column.shortText || column.type == DescriptorColumnType::Integer ||
           column.type == DescriptorColumnType::Real || column.type == DescriptorColumnType::Boolean;
}

std::size_t indexOfRuntime(const TableDescriptor& rt, std::string_view name) noexcept {
    for (std::size_t i = 0; i < rt.columns.size(); ++i) {
        if (rt.columns[i].name == name) return i;
    }
    return rt.columns.size();
}

Json valueOfRuntime(const ColumnDescriptor& col, const Cell& cell) {
    if (isNull(cell)) return nullptr;
    if (col.type == DescriptorColumnType::Boolean) {
        if (const auto* number = std::get_if<std::int64_t>(&cell)) return *number != 0;
        if (const auto* real = std::get_if<double>(&cell)) return *real != 0;
    }
    if (col.type == DescriptorColumnType::JsonText) {
        const auto* text = std::get_if<std::string>(&cell);
        const Json parsed = text != nullptr ? Json::parse(*text, nullptr, false) : Json();
        return parsed.is_discarded() ? Json(nullptr) : parsed;
    }
    return store::cellJson(cell);
}

Cell filterCellRuntime(const ColumnDescriptor& column, const Json& value, std::string_view where) {
    Column tmp;
    tmp.name = column.name;
    tmp.type = columnTypeOf(column.type);
    tmp.notNull = column.notNull;
    tmp.fixed = column.fixed;
    tmp.shortText = column.shortText;
    return checkedCell(tmp, Ordered::parse(value.dump()), where, false);
}

const ColumnDescriptor& filterableRuntime(const TableDescriptor& rt, const Json& object, std::string_view where) {
    const std::string name = object.is_object() ? store::stringOf(object, "column") : std::string();
    const ColumnDescriptor* column = rt.findColumn(name);
    if (column == nullptr) throw invalid(std::string(where) + ".column names no column of " + rt.kind + ": " + name);
    if (column->type == DescriptorColumnType::JsonText) {
        throw invalid(std::string(where) + ".column " + name + " is a JSON column, which is not filterable");
    }
    return *column;
}

bool workspaceInScope(sqlite3* db, const store::Scope& scope, const std::string& userId, const std::string& id) {
    Statement q(db, "SELECT id FROM projects WHERE user_id = ? AND workspace_id = ? AND deleted_at IS NULL");
    q.text(userId).text(id);
    bool covered = false;
    while (!covered && q.row()) covered = scope.names(savesql::textOf(q.all(), "id"));
    store::requireOk(db, q, "the read of the projects of a folder");
    return covered;
}

void requireRuntimeRowScope(sqlite3* db, const TableDescriptor& rt, const store::Scope& scope,
                            const std::string& userId, const std::string& id, const Row& row) {
    if (scope.all) return;
    if (rt.kind == "project") {
        if (!scope.names(id)) throw store::refuse(ErrorCode::GrantDenied, "project is outside the granted scope");
        return;
    }
    if (rt.kind == "message") {
        const std::string threadId = savesql::textOf(row, "thread_id");
        Statement tq(db, "SELECT project_id FROM nodetool_threads WHERE id = ? AND user_id = ?");
        if (!tq.text(threadId).text(userId).row()) {
            store::requireOk(db, tq, "the read of the message thread");
            throw store::refuse(ErrorCode::GrantDenied, "the message's thread is in a project outside the granted scope");
        }
        const std::string projectId = savesql::textOf(tq.all(), "project_id");
        if (!scope.covers(userId, projectId)) {
            throw store::refuse(ErrorCode::GrantDenied, "the message's thread is in a project outside the granted scope");
        }
        return;
    }
    if (rt.kind == "workspace") {
        const std::string projectId = savesql::textOf(row, "project_id");
        if (!workspaceInScope(db, scope, userId, id) && !scope.covers(userId, projectId)) {
            throw store::refuse(ErrorCode::GrantDenied, "workspace is outside the granted scope");
        }
        return;
    }
    if (rt.findColumn("project_id") != nullptr) {
        requireScope(scope, userId, savesql::textOf(row, "project_id"), "the " + rt.kind);
        return;
    }
    throw store::refuse(ErrorCode::GrantDenied, "the " + rt.kind + " is outside the granted scope");
}

void addRuntimeScopeCondition(const TableDescriptor& rt, const std::string& userId, const store::Scope& scope, Fragment& where) {
    if (scope.all) return;
    if (rt.kind == "project") {
        if (scope.projects.empty()) {
            where.add("0");
            return;
        }
        std::string marks;
        std::vector<Cell> values;
        for (const auto& project : scope.projects) {
            marks += marks.empty() ? "?" : ", ?";
            values.emplace_back(project);
        }
        where.add("t.id IN (" + marks + ")", std::move(values));
        return;
    }
    if (rt.kind == "message") {
        std::vector<Cell> values;
        values.emplace_back(userId);
        const std::string cond = scopeCondition("th.project_id", userId, scope, values);
        where.add("EXISTS (SELECT 1 FROM nodetool_threads th WHERE th.id = t.thread_id AND th.user_id = ? AND " + cond + ")",
                  std::move(values));
        return;
    }
    if (rt.kind == "workspace") {
        std::vector<Cell> values;
        std::string cond;
        if (!scope.projects.empty()) {
            values.emplace_back(userId);
            std::string marks;
            for (const auto& project : scope.projects) {
                marks += marks.empty() ? "?" : ", ?";
                values.emplace_back(project);
            }
            cond = "EXISTS (SELECT 1 FROM projects p WHERE p.user_id = ? AND p.workspace_id = t.id AND p.deleted_at IS NULL AND p.id IN (" +
                   marks + "))";
        }
        const std::string projCond = scopeCondition("t.project_id", userId, scope, values);
        where.add(cond.empty() ? projCond : "(" + cond + " OR " + projCond + ")", std::move(values));
        return;
    }
    if (rt.findColumn("project_id") != nullptr) {
        std::vector<Cell> values;
        const std::string cond = scopeCondition("t.project_id", userId, scope, values);
        where.add(cond, std::move(values));
        return;
    }
    throw store::refuse(ErrorCode::GrantDenied, "the " + rt.kind + " is outside the granted scope");
}

Json listRuntime(sqlite3* db, const std::string& userId, const Json& input, const store::Scope& scope,
                 const TableDescriptor& rt) {
    for (const char* legacy : {"query", "projectId"}) {
        if (input.contains(legacy)) {
            throw invalid("rows.list of " + rt.kind + " takes where, order, limit, cursor and columns, not " + legacy);
        }
    }
    const std::size_t idIndex = indexOfRuntime(rt, "id");
    if (idIndex >= rt.columns.size()) throw invalid("rows.list descriptor for " + rt.kind + " has no id column");

    Columns answered;
    if (const auto it = input.find("columns"); it != input.end() && !it->is_null()) {
        if (!it->is_array() || it->size() > rt.columns.size()) {
            throw invalid("columns must be an array of at most " + std::to_string(rt.columns.size()) + " column names");
        }
        answered.assign(rt.columns.size(), false);
        answered[idIndex] = true;
        Json unknown = Json::array();
        for (const Json& name : *it) {
            if (name.is_string() && rt.findColumn(name.get_ref<const std::string&>()) != nullptr) {
                answered[indexOfRuntime(rt, name.get_ref<const std::string&>())] = true;
            } else {
                unknown.push_back(name.is_string() ? name : Json(name.dump()));
            }
        }
        if (!unknown.empty()) {
            throw invalid("columns names columns that " + rt.kind + " does not declare", {{"unknownFields", std::move(unknown)}});
        }
    }

    Fragment where;
    if (rt.findColumn("user_id") != nullptr) {
        where.add("t.user_id = ?", {Cell(userId)});
    }
    addRuntimeScopeCondition(rt, userId, scope, where);

    const Json filters = listMember(input, "where");
    if (!filters.is_array() || filters.size() > kMaxFilters) {
        throw invalid("where must be an array of at most " + std::to_string(kMaxFilters) + " filters");
    }
    for (std::size_t i = 0; i < filters.size(); ++i) {
        const std::string at = "where[" + std::to_string(i) + "]";
        const Json& filter = filters[i];
        const ColumnDescriptor& column = filterableRuntime(rt, filter, at);
        const std::string e = "t." + column.name;
        const std::string op = store::stringOf(filter, "op");
        const Json value = filter.value("value", Json());
        if (op == "=" || op == "<" || op == ">") {
            where.add(e + " " + op + " ?", {filterCellRuntime(column, value, at + ".value")});
        } else if (op == "in") {
            if (!value.is_array() || value.size() > kMaxInValues) {
                throw invalid(at + ".value must be an array of at most " + std::to_string(kMaxInValues) + " values");
            }
            if (value.empty()) {
                where.add("0");
                continue;
            }
            std::vector<Cell> cells;
            std::string marks;
            for (const auto& item : value) {
                cells.push_back(filterCellRuntime(column, item, at + ".value"));
                marks += marks.empty() ? "?" : ", ?";
            }
            where.add(e + " IN (" + marks + ")", std::move(cells));
        } else if (op == "is null") {
            if (!value.is_null()) throw invalid(at + " is an is null filter, which takes no value");
            where.add(e + " IS NULL");
        } else {
            throw invalid(at + ".op must be =, in, <, > or is null");
        }
    }

    const Json order = listMember(input, "order");
    if (!order.is_array() || order.size() > kMaxFilters) {
        throw invalid("order must be an array of at most " + std::to_string(kMaxFilters) + " keys");
    }
    std::vector<const ColumnDescriptor*> columns;
    std::vector<SortKey> keys;
    for (std::size_t i = 0; i < order.size(); ++i) {
        const std::string at = "order[" + std::to_string(i) + "]";
        const ColumnDescriptor& column = filterableRuntime(rt, order[i], at);
        if (!orderableRuntime(column)) {
            throw invalid(at + ".column " + column.name + " holds free text, which cannot order a list");
        }
        if (std::find(columns.begin(), columns.end(), &column) != columns.end()) {
            throw invalid(at + ".column " + column.name + " is in the order twice");
        }
        const auto direction = order[i].find("direction");
        const bool given = direction != order[i].end() && !direction->is_null();
        if (given && *direction != "asc" && *direction != "desc") throw invalid(at + ".direction must be asc or desc");
        columns.push_back(&column);
        keys.push_back({"t." + column.name, given && *direction == "desc", nullptr});
    }
    columns.push_back(&rt.columns[idIndex]);
    keys.push_back({"t.id", !keys.empty() && keys.back().descending, nullptr});

    Columns read = answered;
    if (!read.empty()) {
        for (const ColumnDescriptor* column : columns) read[indexOfRuntime(rt, column->name)] = true;
    }

    std::int64_t limit = kDefaultLimit;
    if (const auto it = input.find("limit"); it != input.end() && !it->is_null()) {
        if (!it->is_number_integer() || it->get<std::int64_t>() < 1 || it->get<std::int64_t>() > kMaxLimit) {
            throw invalid("limit must be an integer from 1 to " + std::to_string(kMaxLimit));
        }
        limit = it->get<std::int64_t>();
    }
    if (const auto it = input.find("cursor"); it != input.end() && !it->is_null() && !(it->is_string() && it->get_ref<const std::string&>().empty())) {
        const Json values = it->is_string() && it->get_ref<const std::string&>().size() <= kMaxCursorBytes
                                ? Json::parse(it->get<std::string>(), nullptr, false)
                                : Json();
        if (!values.is_array() || values.size() != keys.size()) throw invalid("cursor does not belong to this order");
        for (std::size_t i = 0; i < keys.size(); ++i) {
            auto cell = cursorCell(values[i]);
            if (!cell || (i + 1 == keys.size() && isNull(*cell))) throw invalid("cursor does not belong to this order");
            keys[i].after = std::move(*cell);
        }
        Fragment after = afterCursor(keys, 0);
        where.add(after.sql, std::move(after.values));
    }

    std::string selectCols;
    for (std::size_t i = 0; i < rt.columns.size(); ++i) {
        if (keeps(read, i)) {
            selectCols += (selectCols.empty() ? "t." : ", t.") + rt.columns[i].name + " AS " + rt.columns[i].name;
        }
    }
    std::string orderBy;
    for (const SortKey& key : keys) orderBy += (orderBy.empty() ? "" : ", ") + key.expression + (key.descending ? " DESC" : " ASC");
    std::string sql = "SELECT " + selectCols + " FROM " + rt.table + " t";
    if (!where.sql.empty()) sql += " WHERE " + where.sql;
    sql += " ORDER BY " + orderBy + " LIMIT " + std::to_string(limit + 1);
    auto rows = query(db, sql, where.values, "the list of " + rt.kind);

    Json next = nullptr;
    if (static_cast<std::int64_t>(rows.size()) > limit) {
        rows.pop_back();
        Json values = Json::array();
        for (const ColumnDescriptor* column : columns) {
            const Cell& cell = savesql::cellOf(rows.back(), column->name);
            if (const auto* real = std::get_if<double>(&cell)) {
                if (!std::isfinite(*real)) {
                    throw store::refuse(ErrorCode::Corrupt, "the stored " + column->name + " is not a finite number");
                }
                values.push_back(*real);
            } else {
                values.push_back(store::cellJson(cell));
            }
        }
        std::string cursor = values.dump();
        if (cursor.size() > kMaxCursorBytes) throw store::refuse(ErrorCode::Corrupt, "a stored value of the order is longer than a cursor holds");
        next = std::move(cursor);
    }

    Json out = Json::array();
    for (const Row& row : rows) {
        Json item = Json::object();
        for (std::size_t i = 0; i < rt.columns.size(); ++i) {
            if (keeps(answered, i)) item[rt.columns[i].name] = valueOfRuntime(rt.columns[i], savesql::cellOf(row, rt.columns[i].name));
        }
        out.push_back(std::move(item));
    }
    return {{"rows", std::move(out)}, {"next", std::move(next)}};
}

} // namespace

const Descriptor* descriptor(std::string_view kind) noexcept {
    const auto it = std::find_if(kDescriptors.begin(), kDescriptors.end(), [kind](const Descriptor& d) { return d.kind == kind; });
    return it == kDescriptors.end() ? nullptr : &*it;
}

bool serves(std::string_view method) noexcept { return method == "rows.put" || method == "rows.patch" || method == "rows.batch"; }

RowWriteOutcome write(sqlite3* db, const std::string& userId, std::string_view method, const std::string& input,
                      std::uint64_t maxReplyBytes, const DescriptorRegistry* registry) {
    RowWriteOutcome outcome;
    try {
        const Ordered body = input.empty() ? Ordered::object() : Ordered::parse(input, nullptr, false);
        if (!body.is_object()) throw invalid("the input of " + std::string(method) + " is not a JSON object");
        Json scopeInput = Json::object();
        if (const auto it = body.find("scope"); it != body.end()) scopeInput["scope"] = Json::parse(it->dump());
        const store::Scope scope = store::Scope::of(scopeInput);
        if (!scope.valid) throw store::invalidScope();
        const Call call{db, userId, scope, registry};
        // One transaction: a failed check or write of a batch leaves every row as it was.
        savesql::Transaction transaction(db);
        if (!transaction.open()) throw store::refuse(ErrorCode::Busy, "the database is busy");
        Json answer;
        if (method == "rows.put") answer = put(call, body, "row input");
        else if (method == "rows.patch") answer = patch(call, body, "row input", false);
        else if (method == "rows.batch") answer = batch(call, body);
        else throw store::refuse(ErrorCode::Unsupported, std::string(method) + " is not a generic row operation");
        // The answer is measured before the commit, so no refusal follows a stored write.
        std::string reply = answer.dump();
        if (reply.size() > maxReplyBytes) {
            throw store::refuse(ErrorCode::TooLarge, "the answer of " + std::string(method) + " is above the payload limit, so nothing was written",
                                {{"limit", maxReplyBytes}});
        }
        if (!transaction.commit()) throw store::refuse(ErrorCode::Internal, "the write did not commit");
        outcome.payload = std::move(reply);
    } catch (Refusal& refusal) {
        outcome.error = std::move(refusal.error);
    } catch (const nlohmann::json::exception& error) {
        outcome.error = wire::WireError::make(ErrorCode::Internal, std::string("the write failed: ") + error.what());
    } catch (const std::exception& error) {
        outcome.error = wire::WireError::make(ErrorCode::Internal, std::string("the write failed: ") + error.what());
    } catch (...) {
        outcome.error = wire::WireError::make(ErrorCode::Internal, "the write failed with an unknown exception");
    }
    return outcome;
}

Json list(sqlite3* db, const std::string& userId, const Json& input, const store::Scope& scope,
          const DescriptorRegistry* registry) {
    const std::string kind = store::stringOf(input, "kind");
    const TableDescriptor* rt = nullptr;
    if (registry != nullptr) {
        rt = registry->findByKind(kind);
        if (rt == nullptr) throw invalid("rows.list is not enabled in descriptors.json for " + kind);
        if (!rt->allows(RowOperation::List)) {
            throw store::refuse(ErrorCode::GrantDenied, "descriptors.json does not permit list on " + kind);
        }
    }
    const Descriptor* found = descriptor(kind);
    if (found == nullptr) {
        if (rt != nullptr) return listRuntime(db, userId, input, scope, *rt);
        throw invalid("rows.list has no descriptor for " + kind);
    }
    const Descriptor& d = *found;
    for (const char* legacy : {"query", "projectId"}) {
        if (input.contains(legacy)) throw invalid("rows.list of " + kind + " takes where, order, limit, cursor and columns, not " + legacy);
    }

    // The columns of each answered row: the ones `columns` names and the id. Absent or null: every column.
    Columns answered;
    if (const auto it = input.find("columns"); it != input.end() && !it->is_null()) {
        if (!it->is_array() || it->size() > d.columns.size()) {
            throw invalid("columns must be an array of at most " + std::to_string(d.columns.size()) + " column names");
        }
        answered.assign(d.columns.size(), false);
        answered[indexOf(d, "id")] = true;
        Json unknown = Json::array();
        for (const Json& name : *it) {
            if (name.is_string() && columnOf(d, name.get<std::string>()) != nullptr) answered[indexOf(d, name.get<std::string>())] = true;
            else unknown.push_back(name.is_string() ? name : Json(name.dump()));
        }
        if (!unknown.empty()) throw invalid("columns names columns that " + kind + " does not declare", {{"unknownFields", std::move(unknown)}});
    }

    Fragment where = ownedCondition(d, userId);
    if (!scope.all) {
        std::vector<Cell> values;
        const std::string condition = scopeCondition(projectColumn(d), userId, scope, values);
        where.add(condition, std::move(values));
    }

    const Json filters = listMember(input, "where");
    if (!filters.is_array() || filters.size() > kMaxFilters) throw invalid("where must be an array of at most " + std::to_string(kMaxFilters) + " filters");
    for (std::size_t i = 0; i < filters.size(); ++i) {
        const std::string at = "where[" + std::to_string(i) + "]";
        const Json& filter = filters[i];
        const Column& column = filterable(d, filter, at);
        const std::string e = "t." + std::string(column.name);
        const std::string op = store::stringOf(filter, "op");
        const Json value = filter.value("value", Json());
        if (op == "=" || op == "<" || op == ">") {
            where.add(e + " " + op + " ?", {filterCell(column, value, at + ".value")});
        } else if (op == "in") {
            if (!value.is_array() || value.size() > kMaxInValues) throw invalid(at + ".value must be an array of at most " + std::to_string(kMaxInValues) + " values");
            if (value.empty()) {
                where.add("0");
                continue;
            }
            std::vector<Cell> cells;
            std::string marks;
            for (const auto& item : value) {
                cells.push_back(filterCell(column, item, at + ".value"));
                marks += marks.empty() ? "?" : ", ?";
            }
            where.add(e + " IN (" + marks + ")", std::move(cells));
        } else if (op == "is null") {
            if (!value.is_null()) throw invalid(at + " is an is null filter, which takes no value");
            where.add(e + " IS NULL");
        } else {
            throw invalid(at + ".op must be =, in, <, > or is null");
        }
    }

    // The declared columns of the order, then the row id as the final tie-breaker.
    const Json order = listMember(input, "order");
    if (!order.is_array() || order.size() > kMaxFilters) throw invalid("order must be an array of at most " + std::to_string(kMaxFilters) + " keys");
    // Each orderable column at most once, so every cursor stays inside cursorBound.
    std::vector<const Column*> columns;
    std::vector<SortKey> keys;
    for (std::size_t i = 0; i < order.size(); ++i) {
        const std::string at = "order[" + std::to_string(i) + "]";
        const Column& column = filterable(d, order[i], at);
        if (!orderable(column)) throw invalid(at + ".column " + std::string(column.name) + " holds free text, which cannot order a list");
        if (std::find(columns.begin(), columns.end(), &column) != columns.end()) {
            throw invalid(at + ".column " + std::string(column.name) + " is in the order twice");
        }
        // Absent or null: ascending.
        const auto direction = order[i].find("direction");
        const bool given = direction != order[i].end() && !direction->is_null();
        if (given && *direction != "asc" && *direction != "desc") throw invalid(at + ".direction must be asc or desc");
        columns.push_back(&column);
        keys.push_back({"t." + std::string(column.name), given && *direction == "desc", nullptr});
    }
    columns.push_back(columnOf(d, "id"));
    keys.push_back({"t.id", !keys.empty() && keys.back().descending, nullptr});
    // The read takes the answered columns and the ones of the cursor.
    Columns read = answered;
    if (!read.empty()) {
        for (const Column* column : columns) read[indexOf(d, column->name)] = true;
    }

    std::int64_t limit = kDefaultLimit;
    if (const auto it = input.find("limit"); it != input.end() && !it->is_null()) {
        if (!it->is_number_integer() || it->get<std::int64_t>() < 1 || it->get<std::int64_t>() > kMaxLimit) {
            throw invalid("limit must be an integer from 1 to " + std::to_string(kMaxLimit));
        }
        limit = it->get<std::int64_t>();
    }
    if (const auto it = input.find("cursor"); it != input.end() && !it->is_null() && !(it->is_string() && it->get_ref<const std::string&>().empty())) {
        // The cursor is the JSON text of the order values and the id of the last row of the page before.
        const Json values = it->is_string() && it->get_ref<const std::string&>().size() <= kMaxCursorBytes
                                ? Json::parse(it->get<std::string>(), nullptr, false)
                                : Json();
        if (!values.is_array() || values.size() != keys.size()) throw invalid("cursor does not belong to this order");
        for (std::size_t i = 0; i < keys.size(); ++i) {
            auto cell = cursorCell(values[i]);
            if (!cell || (i + 1 == keys.size() && isNull(*cell))) throw invalid("cursor does not belong to this order");
            keys[i].after = std::move(*cell);
        }
        Fragment after = afterCursor(keys, 0);
        where.add(after.sql, std::move(after.values));
    }

    std::string orderBy;
    for (const SortKey& key : keys) orderBy += (orderBy.empty() ? "" : ", ") + key.expression + (key.descending ? " DESC" : " ASC");
    auto rows = query(db, "SELECT " + selectList(d, read) + fromOf(d) + " WHERE " + where.sql + " ORDER BY " + orderBy + " LIMIT " + std::to_string(limit + 1),
                      where.values, "the list of " + kind);
    Json next = nullptr;
    if (static_cast<std::int64_t>(rows.size()) > limit) {
        rows.pop_back();
        Json values = Json::array();
        for (const Column* column : columns) values.push_back(cursorValue(*column, savesql::cellOf(rows.back(), column->name)));
        std::string cursor = values.dump();
        // Rows that the daemon wrote stay inside cursorBound. A longer value came
        // from another writer: the daemon issues no cursor that it refuses to read.
        if (cursor.size() > kMaxCursorBytes) throw store::refuse(ErrorCode::Corrupt, "a stored value of the order is longer than a cursor holds");
        next = std::move(cursor);
    }
    Json out = Json::array();
    for (const Row& row : rows) out.push_back(rowJson(d, row, answered));
    return {{"rows", std::move(out)}, {"next", std::move(next)}};
}

Json get(sqlite3* db, const std::string& userId, const Json& input, const store::Scope& scope,
         const DescriptorRegistry* registry) {
    const std::string kind = store::stringOf(input, "kind");
    const TableDescriptor* rt = nullptr;
    if (registry != nullptr) {
        rt = registry->findByKind(kind);
        if (rt == nullptr) throw invalid("rows.get is not enabled in descriptors.json for " + kind);
        if (!rt->allows(RowOperation::Get)) {
            throw store::refuse(ErrorCode::GrantDenied, "descriptors.json does not permit get on " + kind);
        }
    }
    const std::string id = store::stringOf(input, "id");
    if (id.empty()) throw invalid("rows.get needs an id");

    const Descriptor* found = descriptor(kind);
    if (found != nullptr) {
        Columns answered;
        if (const auto colIt = input.find("columns"); colIt != input.end() && !colIt->is_null()) {
            if (!colIt->is_array() || colIt->empty()) throw invalid("rows.get columns must be a non-empty array");
            answered.assign(found->columns.size(), false);
            for (const auto& item : *colIt) {
                if (!item.is_string()) throw invalid("rows.get columns entries must be strings");
                const std::string& name = item.get_ref<const std::string&>();
                if (columnOf(*found, name) == nullptr) throw invalid("rows.get columns names unknown column " + name);
                answered[indexOf(*found, name)] = true;
            }
        }
        const auto loaded = load(db, *found, userId, id);
        if (!loaded) return nullptr;
        requireScope(scope, userId, loaded->projectId, "the " + std::string(found->kind));
        return rowJson(*found, loaded->row, answered);
    }
    if (rt == nullptr) throw invalid("rows.get has no descriptor for " + kind);

    std::vector<const ColumnDescriptor*> selected;
    if (const auto colIt = input.find("columns"); colIt != input.end() && !colIt->is_null()) {
        if (!colIt->is_array() || colIt->empty()) throw invalid("rows.get columns must be a non-empty array");
        for (const auto& item : *colIt) {
            if (!item.is_string()) throw invalid("rows.get columns entries must be strings");
            const ColumnDescriptor* c = rt->findColumn(item.get_ref<const std::string&>());
            if (c == nullptr) throw invalid("rows.get columns names unknown column " + item.get<std::string>());
            selected.push_back(c);
        }
    } else {
        for (const ColumnDescriptor& col : rt->columns) selected.push_back(&col);
    }

    std::vector<std::string> selectNames;
    auto ensureSelected = [&](const std::string& colName) {
        if (std::find(selectNames.begin(), selectNames.end(), colName) == selectNames.end()) {
            selectNames.push_back(colName);
        }
    };
    for (const ColumnDescriptor* col : selected) ensureSelected(col->name);
    if (rt->findColumn("project_id") != nullptr) ensureSelected("project_id");
    if (rt->kind == "message" && rt->findColumn("thread_id") != nullptr) ensureSelected("thread_id");
    std::string cols;
    for (const std::string& name : selectNames) cols += (cols.empty() ? "" : ", ") + name;

    const bool hasUserId = rt->findColumn("user_id") != nullptr;
    std::string sql = "SELECT " + cols + " FROM " + rt->table + " WHERE id = ?";
    if (hasUserId) sql += " AND user_id = ?";
    Statement q(db, sql);
    q.text(id);
    if (hasUserId) q.text(userId);
    if (!q.row()) {
        store::requireOk(db, q, "the read of " + rt->kind);
        return nullptr;
    }
    const Row row = q.all();
    requireRuntimeRowScope(db, *rt, scope, userId, id, row);
    Json out = Json::object();
    for (const ColumnDescriptor* col : selected) {
        out[col->name] = valueOfRuntime(*col, savesql::cellOf(row, col->name));
    }
    return out;
}

} // namespace nodetool::daemon::server::rowgeneric
