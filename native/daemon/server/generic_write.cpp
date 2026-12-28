#include "generic_write.h"

#include "asset_reference_store.h"
#include "document_live_store.h"

#include "save_json.h"
#include "save_sql.h"
#include "trigger_store.h"

#include "nodetool/daemon/transport.h"
#include "nodetool/daemon/wire/frame.h"

#include <algorithm>
#include <charconv>
#include <cmath>
#include <cstdint>
#include <limits>
#include <optional>
#include <set>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

namespace nodetool::daemon::server::genericwrite {
namespace {

using savejson::Ordered;
using savesql::Cell;
using savesql::Row;
using savesql::Statement;
using store::Json;
using store::Refusal;
using wire::ErrorCode;
using enum DescriptorColumnType;

constexpr std::size_t kMaxOps = 256;
constexpr std::size_t kMaxFilters = 32;
constexpr std::size_t kMaxInValues = 1000;
constexpr std::size_t kMaxShortText = 256;
constexpr std::string_view kRowVersion = "row_version";
constexpr std::int64_t kMutationsKeptPerUser = 256;
constexpr std::uint64_t kMutationPruneInterval = 64;

constexpr int kPrimaryKeyFailed = SQLITE_CONSTRAINT_PRIMARYKEY; // NOLINT(bugprone-signed-bitwise): SQLite macro
constexpr int kUniqueFailed = SQLITE_CONSTRAINT_UNIQUE;         // NOLINT(bugprone-signed-bitwise): SQLite macro

Refusal invalid(std::string message, Json data = nullptr) {
    return store::refuse(ErrorCode::Validation, std::move(message), std::move(data));
}

bool isNull(const Cell& cell) noexcept { return std::holds_alternative<std::nullptr_t>(cell); }

std::string_view typeName(DescriptorColumnType type) noexcept {
    switch (type) {
    case Text: return "a string";
    case Integer: return "an integer";
    case Real: return "a number";
    case Boolean: return "true or false";
    case JsonText: return "a JSON value";
    }
    return "a value";
}

std::optional<Cell> cellOf(const ColumnDescriptor& col, const Ordered& value) {
    if (value.is_null()) return Cell(nullptr);
    switch (col.type) {
    case Text:
        if (value.is_string()) return Cell(value.get<std::string>());
        break;
    case Integer:
        if (value.is_number_unsigned() && value.get<std::uint64_t>() > static_cast<std::uint64_t>(std::numeric_limits<std::int64_t>::max())) break;
        if (value.is_number_integer()) return Cell(value.get<std::int64_t>());
        break;
    case Real:
        if (value.is_number()) {
            const double d = value.get<double>();
            if (std::isfinite(d)) return Cell(d);
        }
        break;
    case Boolean:
        if (value.is_boolean()) return Cell(static_cast<std::int64_t>(value.get<bool>() ? 1 : 0));
        break;
    case JsonText:
        return Cell(savejson::stringifyExact(value));
    }
    return std::nullopt;
}

Cell checkedCell(const ColumnDescriptor& col, const Ordered& value, std::string_view where, bool allowNull) {
    auto cell = cellOf(col, value);
    if (!cell) throw invalid(std::string(where) + "." + col.name + " must be " + std::string(typeName(col.type)));
    if (!allowNull && isNull(*cell)) throw invalid(std::string(where) + "." + col.name + " cannot be null");
    return std::move(*cell);
}

Cell storedCell(const ColumnDescriptor& col, const Ordered& value, std::string_view where, bool allowNull) {
    Cell cell = checkedCell(col, value, where, allowNull);
    if (const auto* text = std::get_if<std::string>(&cell); text != nullptr && col.shortText && text->size() > kMaxShortText) {
        throw invalid(std::string(where) + "." + col.name + " must be at most " + std::to_string(kMaxShortText) + " bytes");
    }
    return cell;
}

Cell fallbackCell(const ColumnDescriptor& col) {
    const std::string& text = col.fallback.value_or(std::string());
    if (col.type == Text || col.type == JsonText) return Cell(text);
    if (col.type == Real) {
        try {
            return Cell(std::stod(text));
        } catch (...) {
            return Cell(0.0);
        }
    }
    std::int64_t number = 0;
    (void)std::from_chars(text.data(), text.data() + text.size(), number);
    return Cell(number);
}

Json valueOf(const ColumnDescriptor& col, const Cell& cell) {
    if (isNull(cell)) return nullptr;
    if (col.type == Boolean) {
        if (const auto* n = std::get_if<std::int64_t>(&cell)) return *n != 0;
        if (const auto* d = std::get_if<double>(&cell)) return *d != 0;
    }
    if (col.type == JsonText) {
        const auto* text = std::get_if<std::string>(&cell);
        Json parsed = text != nullptr ? Json::parse(*text, nullptr, false) : Json();
        if (parsed.is_discarded()) throw store::refuse(ErrorCode::Corrupt, "stored " + col.name + " is not valid JSON");
        return parsed;
    }
    return store::cellJson(cell);
}

Json rowJson(const TableDescriptor& desc, const Row& row) {
    Json out = Json::object();
    for (const ColumnDescriptor& col : desc.columns) {
        out[col.name] = valueOf(col, savesql::cellOf(row, col.name));
    }
    return out;
}

Json rowJsonColumns(const TableDescriptor& desc, const Row& row, const std::vector<const ColumnDescriptor*>& cols) {
    if (cols.empty()) return rowJson(desc, row);
    Json out = Json::object();
    for (const ColumnDescriptor* col : cols) {
        out[col->name] = valueOf(*col, savesql::cellOf(row, col->name));
    }
    return out;
}

std::vector<const ColumnDescriptor*> parseReturnColumns(const TableDescriptor& desc, const Ordered& op, std::string_view where) {
    std::vector<const ColumnDescriptor*> selected;
    const auto it = op.find("columns");
    if (it == op.end() || it->is_null()) return selected;
    if (!it->is_array() || it->empty()) {
        throw invalid(std::string(where) + ".columns must be a non-empty array");
    }
    selected.reserve(it->size());
    for (const auto& item : *it) {
        if (!item.is_string()) {
            throw invalid(std::string(where) + ".columns entries must be strings");
        }
        const std::string& name = item.get_ref<const std::string&>();
        const ColumnDescriptor* col = desc.findColumn(name);
        if (col == nullptr) {
            throw invalid(std::string(where) + ".columns names unknown column " + name,
                          {{"unknownFields", Json::array({name})}});
        }
        selected.push_back(col);
    }
    return selected;
}

bool sameCell(const Cell& stored, const Cell& expected) {
    if (isNull(stored) || isNull(expected)) return isNull(stored) && isNull(expected);
    const auto* aStr = std::get_if<std::string>(&stored);
    const auto* bStr = std::get_if<std::string>(&expected);
    if (aStr != nullptr || bStr != nullptr) return aStr != nullptr && bStr != nullptr && *aStr == *bStr;
    const auto* aInt = std::get_if<std::int64_t>(&stored);
    const auto* bInt = std::get_if<std::int64_t>(&expected);
    if (aInt != nullptr && bInt != nullptr) return *aInt == *bInt;
    const double left = aInt != nullptr ? static_cast<double>(*aInt) : std::get<double>(stored);
    const double right = bInt != nullptr ? static_cast<double>(*bInt) : std::get<double>(expected);
    return left == right;
}

std::string textMember(const Ordered& obj, const char* key) {
    const auto it = obj.find(key);
    return it != obj.end() && it->is_string() ? it->get<std::string>() : std::string();
}

const TableDescriptor& resolveDescriptor(const DescriptorRegistry& registry, const std::string& name, RowOperation op,
                                         std::string_view where) {
    const TableDescriptor* desc = registry.findByKind(name);
    if (desc == nullptr) desc = registry.findByTable(name);
    if (desc == nullptr) throw invalid(std::string(where) + " targets a table not enabled in descriptors.json: " + name);
    if (!desc->allows(op)) {
        throw store::refuse(ErrorCode::GrantDenied, "descriptors.json does not permit this operation on " + desc->kind);
    }
    return *desc;
}

struct LegacyDocPatch {
    std::string kind;
    std::string id;
    std::string projectId;
    std::int64_t baseRev = 0;
    std::int64_t newRev = 0;
    std::string updatedAt;
    std::optional<std::int64_t> schemaVersion;
};

struct ExecCtx {
    sqlite3* db;
    const DescriptorRegistry& registry;
    const std::string& userId;
    const std::string& writerId;
    const std::string& mutationId;
    std::vector<LegacyDocPatch>* legacyPatches = nullptr;
};

bool isDocumentContentPatch(const TableDescriptor& desc, const Ordered& setObj) noexcept {
    if (!desc.liveRevisionColumn) return false;
    // Non-content nodetool_assets metadata writes must never bump revision (D1 §1).
    if (desc.kind == "asset" || desc.table == "nodetool_assets") return false;
    const auto canonical = documentlive::normalizeKind(desc.kind);
    if (!canonical) return false;
    for (const auto& [colName, _] : setObj.items()) {
        if (colName == "file_hash" || colName == "file_error" || colName == "file_path" ||
            colName == "updated_at" || colName == "last_writer_instance" || colName == "row_version" ||
            colName == "thumbnail" || colName == "thumbnail_url" || colName == "thumbnail_asset_id") {
            continue;
        }
        return true;
    }
    return false;
}

std::string selectColumns(const TableDescriptor& desc) {
    std::string out;
    for (const ColumnDescriptor& col : desc.columns) {
        out += (out.empty() ? "t." : ", t.") + col.name + " AS " + col.name;
    }
    return out;
}

std::string fromOwned(const TableDescriptor& desc) {
    std::string sql = " FROM " + desc.table + " t";
    if (desc.child) sql += " JOIN nodetool_predictions p ON p.id = t.generation_id";
    return sql;
}

std::optional<Row> loadOwned(const ExecCtx& ctx, const TableDescriptor& desc, const std::string& id) {
    std::string where;
    std::vector<Cell> bound;
    if (desc.child) {
        where = "p.user_id = ? AND t.id = ?";
        bound = {Cell(ctx.userId), Cell(id)};
    } else if (desc.findColumn("user_id") != nullptr) {
        where = "t.user_id = ? AND t.id = ?";
        bound = {Cell(ctx.userId), Cell(id)};
    } else {
        where = "t.id = ?";
        bound = {Cell(id)};
    }
    Statement q(ctx.db, "SELECT " + selectColumns(desc) + fromOwned(desc) + " WHERE " + where + " LIMIT 1");
    for (const Cell& c : bound) q.cell(c);
    if (q.row()) return q.all();
    store::requireOk(ctx.db, q, "the read of " + desc.kind);
    return std::nullopt;
}

[[noreturn]] void refuseSqlWrite(sqlite3* db, const TableDescriptor& desc, std::string_view verb) {
    const int ext = sqlite3_extended_errcode(db);
    const std::string msg = sqlite3_errmsg(db);
    if (ext == kPrimaryKeyFailed || ext == kUniqueFailed) {
        throw store::refuse(ErrorCode::Conflict, "the " + desc.kind + " " + std::string(verb) + " breaks a unique constraint: " + msg);
    }
    throw store::refuse(ErrorCode::Internal, "the " + desc.kind + " " + std::string(verb) + " failed: " + msg);
}

std::vector<std::pair<const ColumnDescriptor*, Cell>> parseExpect(const TableDescriptor& desc, const Ordered& op, std::string_view where,
                                                                  bool required) {
    std::vector<std::pair<const ColumnDescriptor*, Cell>> out;
    const auto it = op.find("expect");
    if (it == op.end() || it->is_null()) {
        if (required) throw invalid(std::string(where) + ".expect must be an object with at least one column");
        return out;
    }
    if (!it->is_object()) throw invalid(std::string(where) + ".expect must be an object");
    if (required && it->empty()) throw invalid(std::string(where) + ".expect must name at least one column");
    for (const auto& item : it->items()) {
        const ColumnDescriptor* col = desc.findColumn(item.key());
        if (col == nullptr) {
            throw invalid(std::string(where) + ".expect names unknown column " + item.key(), {{"unknownFields", Json::array({item.key()})}});
        }
        if (col->type == JsonText) throw invalid(std::string(where) + ".expect cannot compare JSON column " + item.key());
        out.emplace_back(col, checkedCell(*col, item.value(), std::string(where) + ".expect", true));
    }
    return out;
}

void verifyExpect(const TableDescriptor& desc, const Row& row, const std::string& id,
                  const std::vector<std::pair<const ColumnDescriptor*, Cell>>& expected) {
    const bool matches = std::all_of(expected.begin(), expected.end(), [&](const auto& entry) {
        return sameCell(savesql::cellOf(row, entry.first->name), entry.second);
    });
    if (matches) return;
    Json current = Json::object();
    Json data = Json::object();
    for (const auto& [col, val] : expected) {
        Json storedVal = valueOf(*col, savesql::cellOf(row, col->name));
        if (desc.revision && col->name == *desc.revision && storedVal.is_string()) {
            data["currentUpdatedAt"] = storedVal;
        }
        current[col->name] = std::move(storedVal);
    }
    data["current"] = std::move(current);
    throw store::refuse(ErrorCode::Conflict, desc.kind + " " + id + " does not hold the expected values", std::move(data));
}

// Writes one version snapshot of `row` into `desc.versions->table` inside a SQLite SAVEPOINT.
// Any failure rolls back only the savepoint and never fails the main write.
void writeVersionSnapshot(const ExecCtx& ctx, const TableDescriptor& desc, const Row& row,
                          const std::string& saveType, const std::optional<std::string>& label) {
    if (!desc.versions) return;
    const VersionPolicy& vp = *desc.versions;
    const std::string id = savesql::textOf(row, "id");

    std::string snapshotErr;
    {
        savesql::Savepoint sp(ctx.db);
        if (!sp.open()) {
            if (sqlite3_get_autocommit(ctx.db) != 0) {
                throw store::refuse(ErrorCode::Internal,
                                    std::string("version snapshot lost outer transaction: ") + sqlite3_errmsg(ctx.db));
            }
            return;
        }

        std::int64_t nextVer = 1;
        bool ok = true;
        {
            Statement maxQ(ctx.db, "SELECT COALESCE(MAX(version), 0) + 1 AS next FROM " + vp.table + " WHERE " + vp.foreignKey + " = ?");
            if (!maxQ.text(id).row()) {
                snapshotErr = sqlite3_errmsg(ctx.db);
                ok = false;
            } else {
                nextVer = savesql::integerOf(maxQ.all(), "next");
            }
        }

        if (ok) {
            std::vector<std::pair<std::string, Cell>> cols;
            cols.emplace_back("id", Cell(transport::randomHex32()));
            cols.emplace_back(vp.foreignKey, Cell(id));
            cols.emplace_back("user_id", Cell(ctx.userId));
            cols.emplace_back("version", Cell(nextVer));
            cols.emplace_back("save_type", Cell(saveType));
            cols.emplace_back("created_at", Cell(store::nowIso()));
            if (label.has_value()) {
                cols.emplace_back("name", Cell(*label));
            }
            for (const std::string& copyCol : vp.copyColumns) {
                if (copyCol == "name" && label.has_value()) continue;
                cols.emplace_back(copyCol, savesql::cellOf(row, copyCol));
            }

            std::string names;
            std::string marks;
            for (const auto& [colName, _] : cols) {
                names += (names.empty() ? "" : ", ") + colName;
                marks += marks.empty() ? "?" : ", ?";
            }
            Statement ins(ctx.db, "INSERT INTO " + vp.table + " (" + names + ") VALUES (" + marks + ")");
            for (const auto& [_, cell] : cols) ins.cell(cell);
            if (!ins.done()) {
                snapshotErr = sqlite3_errmsg(ctx.db);
                ok = false;
            }

            if (ok && saveType == "autosave" && vp.maxKeep > 0) {
                Statement prune(ctx.db, "DELETE FROM " + vp.table + " WHERE " + vp.foreignKey +
                                            " = ? AND save_type = 'autosave' AND id NOT IN (SELECT id FROM " + vp.table + " WHERE " +
                                            vp.foreignKey + " = ? AND save_type = 'autosave' ORDER BY version DESC LIMIT ?)");
                if (!prune.text(id).text(id).integer(static_cast<std::int64_t>(vp.maxKeep)).done()) {
                    snapshotErr = sqlite3_errmsg(ctx.db);
                    ok = false;
                }
            }
        }
        if (ok) sp.release();
        // Otherwise Savepoint destructor rolls back only the snapshot.
    }
    // N4: if SQLite aborted/rolled back the outer transaction (e.g. RAISE(ROLLBACK), IO error, FULL),
    // the savepoint is gone and further writes would autocommit. Abort the entire batch now.
    if (sqlite3_get_autocommit(ctx.db) != 0) {
        throw store::refuse(ErrorCode::Internal,
                            "version snapshot rolled back the outer transaction" +
                                (snapshotErr.empty() ? std::string() : ": " + snapshotErr));
    }
}

bool withinAutosaveInterval(sqlite3* db, const VersionPolicy& vp, const std::string& id) {
    Statement ageQ(db, "SELECT (julianday('now') - julianday(created_at)) * 86400000.0 AS age FROM " + vp.table +
                           " WHERE " + vp.foreignKey + " = ? AND save_type = 'autosave' ORDER BY version DESC LIMIT 1");
    if (ageQ.text(id).row()) {
        const Cell cell = savesql::cellOf(ageQ.all(), "age");
        if (const auto* ageMs = std::get_if<double>(&cell); ageMs != nullptr && *ageMs < static_cast<double>(vp.minIntervalMs)) {
            return true;
        }
    }
    return false;
}

// Snapshots `stored` (before UPDATE) into `desc.versions->table` when `keepPrevious` is set.
void maybeKeepPrevious(const ExecCtx& ctx, const TableDescriptor& desc, const Row& stored, const Ordered& op, std::string_view where) {
    const auto kpIt = op.find("keepPrevious");
    if (kpIt == op.end() || kpIt->is_null() || (kpIt->is_boolean() && !kpIt->get<bool>())) return;

    enum class Mode : std::uint8_t { OtherWriter, Auto, Labeled };
    Mode mode = Mode::OtherWriter;
    std::optional<std::string> label;
    if (kpIt->is_string()) {
        const std::string& s = kpIt->get_ref<const std::string&>();
        if (s == "other_writer") mode = Mode::OtherWriter;
        else if (s == "auto") mode = Mode::Auto;
        else throw invalid(std::string(where) + ".keepPrevious must be \"other_writer\", \"auto\", or {label}");
    } else if (kpIt->is_object()) {
        const auto lbl = kpIt->find("label");
        if (lbl == kpIt->end() || !lbl->is_string() || lbl->get_ref<const std::string&>().empty()) {
            throw invalid(std::string(where) + ".keepPrevious.label must be a non-empty string");
        }
        mode = Mode::Labeled;
        label = lbl->get<std::string>();
    } else {
        throw invalid(std::string(where) + ".keepPrevious must be \"other_writer\", \"auto\", or {label}");
    }

    if (!desc.versions) return;
    const VersionPolicy& vp = *desc.versions;
    const std::string id = savesql::textOf(stored, "id");

    if (mode == Mode::OtherWriter) {
        if (!desc.writer) return;
        const std::string prevWriter = savesql::textOf(stored, *desc.writer);
        if (prevWriter.empty() || prevWriter == ctx.writerId) return;
    } else if (mode == Mode::Auto) {
        if (withinAutosaveInterval(ctx.db, vp, id)) return;
    }

    const std::string saveType = (mode == Mode::Labeled) ? "manual" : "autosave";
    writeVersionSnapshot(ctx, desc, stored, saveType, label);
}

// Parsed `keepWritten` directive (W2-7): snapshots the *written* row right after UPDATE.
struct KeepWrittenSpec {
    bool enabled = false;
    bool autosave = false;
    std::optional<std::string> label;
};

KeepWrittenSpec parseKeepWritten(const Ordered& op, std::string_view where) {
    KeepWrittenSpec spec;
    const auto kwIt = op.find("keepWritten");
    if (kwIt == op.end() || kwIt->is_null() || (kwIt->is_boolean() && !kwIt->get<bool>())) return spec;
    if (kwIt->is_boolean() && kwIt->get<bool>()) {
        spec.enabled = true;
        return spec;
    }
    if (kwIt->is_string()) {
        const std::string& s = kwIt->get_ref<const std::string&>();
        if (s == "auto") {
            spec.enabled = true;
            spec.autosave = true;
            return spec;
        }
        throw invalid(std::string(where) + ".keepWritten must be true, \"auto\", or {label}");
    }
    if (kwIt->is_object()) {
        const auto lbl = kwIt->find("label");
        if (lbl == kwIt->end() || lbl->is_null()) {
            spec.enabled = true;
            return spec;
        }
        if (!lbl->is_string() || lbl->get_ref<const std::string&>().empty()) {
            throw invalid(std::string(where) + ".keepWritten.label must be a non-empty string");
        }
        spec.enabled = true;
        spec.label = lbl->get<std::string>();
        return spec;
    }
    throw invalid(std::string(where) + ".keepWritten must be true, \"auto\", or {label}");
}

void maybeKeepWritten(const ExecCtx& ctx, const TableDescriptor& desc, const Row& updated, const KeepWrittenSpec& spec) {
    if (!spec.enabled || !desc.versions) return;
    const VersionPolicy& vp = *desc.versions;
    const std::string id = savesql::textOf(updated, "id");
    if (spec.autosave && withinAutosaveInterval(ctx.db, vp, id)) return;
    const std::string saveType = spec.autosave ? "autosave" : "manual";
    writeVersionSnapshot(ctx, desc, updated, saveType, spec.label);
}

Json runPut(const ExecCtx& ctx, const TableDescriptor& desc, const Ordered& op, std::string_view where) {
    const auto valIt = op.find("values");
    if (valIt == op.end() || !valIt->is_object()) throw invalid(std::string(where) + ".values must be an object");
    const Ordered& values = *valIt;

    Json unknown = Json::array();
    for (const auto& item : values.items()) {
        if (desc.findColumn(item.key()) == nullptr) unknown.push_back(item.key());
    }
    if (!unknown.empty()) {
        throw invalid(std::string(where) + ".values has undeclared columns for " + desc.kind, {{"unknownFields", std::move(unknown)}});
    }
    if (desc.findColumn(kRowVersion) != nullptr && values.contains(kRowVersion)) {
        throw invalid(std::string(where) + ".values.row_version is managed by the daemon");
    }

    const std::string valWhere = std::string(where) + ".values";
    std::vector<std::pair<const ColumnDescriptor*, Cell>> cells;
    cells.reserve(desc.columns.size());
    for (const ColumnDescriptor& col : desc.columns) {
        Cell cell = nullptr;
        if (const auto it = values.find(col.name); it != values.end()) cell = storedCell(col, *it, valWhere, true);
        else if (col.fallback) cell = fallbackCell(col);

        if (!desc.child && col.name == "user_id") {
            if (!isNull(cell) && std::get<std::string>(cell) != ctx.userId) {
                throw store::refuse(ErrorCode::GrantDenied, "row belongs to another user");
            }
            cell = ctx.userId;
        }
        if (desc.writer && col.name == *desc.writer && isNull(cell) && !ctx.writerId.empty()) {
            cell = ctx.writerId;
        }
        if (col.notNull && isNull(cell)) throw invalid(valWhere + "." + col.name + " is required");
        cells.emplace_back(&col, std::move(cell));
    }

    const auto cellNamed = [&cells, &desc, &valWhere](std::string_view name) -> const Cell& {
        const auto it = std::find_if(cells.begin(), cells.end(), [name](const auto& e) { return e.first->name == name; });
        if (it == cells.end()) {
            throw invalid(valWhere + " for " + desc.kind + " is missing required column " + std::string(name));
        }
        return it->second;
    };
    const std::string id = std::get<std::string>(cellNamed("id"));
    if (id.empty()) throw invalid(valWhere + ".id must not be empty");
    // CPP-130: ordinary document inserts must start at revision 0.
    if (desc.liveRevisionColumn && values.contains(*desc.liveRevisionColumn)) {
        const auto* initRev = std::get_if<std::int64_t>(&cellNamed(*desc.liveRevisionColumn));
        if (initRev == nullptr || *initRev != 0) {
            throw invalid(valWhere + "." + *desc.liveRevisionColumn + " must be 0 on insert");
        }
    }

    if (desc.child) {
        const std::string genId = std::get<std::string>(cellNamed("generation_id"));
        const TableDescriptor* predDesc = ctx.registry.findByKind("prediction");
        if (predDesc == nullptr || !loadOwned(ctx, *predDesc, genId)) {
            throw store::refuse(ErrorCode::NotFound, "generation " + genId + " not found");
        }
        if (desc.link) {
            const std::string linkId = std::get<std::string>(cellNamed(desc.link->column));
            const TableDescriptor* linkDesc = ctx.registry.findByKind(desc.link->kind);
            const auto linked = linkDesc != nullptr ? loadOwned(ctx, *linkDesc, linkId) : std::nullopt;
            if (!linked || savesql::textOf(*linked, "generation_id") != genId) {
                throw invalid(valWhere + "." + desc.link->column + " names no " + desc.link->kind + " of generation " + genId);
            }
        }
    }

    std::string names;
    std::string marks;
    for (const auto& [col, _] : cells) {
        names += (names.empty() ? "" : ", ") + col->name;
        marks += marks.empty() ? "?" : ", ?";
    }
    Statement ins(ctx.db, "INSERT INTO " + desc.table + " (" + names + ") VALUES (" + marks + ")");
    for (const auto& [_, cell] : cells) ins.cell(cell);
    if (!ins.done()) refuseSqlWrite(ctx.db, desc, "insert");

    const auto inserted = loadOwned(ctx, desc, id);
    if (!inserted) throw store::refuse(ErrorCode::Internal, "inserted " + desc.kind + " row could not be read back");
    if (desc.kind == "workflow") {
        const std::string graphText = savesql::textOf(*inserted, "graph");
        if (!graphText.empty() && !triggers::syncWorkflowTriggers(ctx.db, ctx.userId, id, graphText)) {
            throw store::refuse(ErrorCode::Internal,
                                std::string("failed to sync workflow triggers: ") + sqlite3_errmsg(ctx.db));
        }
    }
    return rowJson(desc, *inserted);
}

Json runPatch(const ExecCtx& ctx, const TableDescriptor& desc, const Ordered& op, std::string_view where, bool checkOnly) {
    const std::string id = textMember(op, "id");
    if (id.empty()) throw invalid(std::string(where) + ".id must be a non-empty string");

    const auto expected = parseExpect(desc, op, where, checkOnly || desc.revision.has_value());
    if (!checkOnly && desc.revision.has_value()) {
        const bool hasRev = std::any_of(expected.begin(), expected.end(), [&](const auto& entry) {
            return entry.first->name == *desc.revision;
        });
        if (!hasRev) {
            throw invalid(std::string(where) + ".expect must include revision column " + *desc.revision + " for " + desc.kind);
        }
    }
    std::vector<std::pair<const ColumnDescriptor*, Cell>> changes;

    const auto setIt = op.find("set");
    if (checkOnly) {
        if (setIt != op.end()) throw invalid(std::string(where) + " is a check and takes no set");
    } else {
        if (setIt == op.end() || !setIt->is_object() || setIt->empty()) {
            throw invalid(std::string(where) + ".set must be a non-empty object");
        }
        for (const auto& item : setIt->items()) {
            const ColumnDescriptor* col = desc.findColumn(item.key());
            if (col == nullptr) {
                throw invalid(std::string(where) + ".set names unknown column " + item.key(), {{"unknownFields", Json::array({item.key()})}});
            }
            if (col->fixed) throw invalid(std::string(where) + ".set cannot change fixed column " + item.key());
            if (col->name == kRowVersion) throw invalid(std::string(where) + ".set cannot change daemon-managed row_version");
            changes.emplace_back(col, storedCell(*col, item.value(), std::string(where) + ".set", !col->notNull));
        }
    }

    const auto returnColumns = parseReturnColumns(desc, op, where);
    const auto stored = loadOwned(ctx, desc, id);
    if (!stored) throw store::refuse(ErrorCode::NotFound, desc.kind + " " + id + " not found");
    verifyExpect(desc, *stored, id, expected);
    if (checkOnly) return rowJsonColumns(desc, *stored, returnColumns);

    // Schema version non-downgrade guard (section 3.4).
    if (desc.schemaVersion) {
        for (const auto& [col, cell] : changes) {
            if (col->name != *desc.schemaVersion) continue;
            const auto* requested = std::get_if<std::int64_t>(&cell);
            const std::int64_t current = savesql::integerOf(*stored, *desc.schemaVersion);
            if (requested != nullptr && *requested < current) {
                throw store::refuse(ErrorCode::SchemaDowngrade,
                                    desc.kind + " " + id + " cannot downgrade " + *desc.schemaVersion + " from " +
                                        std::to_string(current) + " to " + std::to_string(*requested),
                                    {{"current", current}, {"requested", *requested}});
            }
        }
    }

    const KeepWrittenSpec keepWritten = parseKeepWritten(op, where);
    maybeKeepPrevious(ctx, desc, *stored, op, where);

    // N7: every revisioned patch MUST strictly advance the revision column so a stale
    // concurrent writer with the same expect predicate can never succeed after this write.
    if (desc.revision.has_value()) {
        if (const ColumnDescriptor* revCol = desc.findColumn(*desc.revision); revCol != nullptr) {
            const auto revIt = std::find_if(changes.begin(), changes.end(), [&](const auto& entry) {
                return entry.first->name == *desc.revision;
            });
            if (revCol->type == Integer) {
                const std::int64_t currentRev = savesql::integerOf(*stored, *desc.revision);
                const auto nextRev = store::tryNextRevision(currentRev);
                if (!nextRev) {
                    throw invalid(std::string(where) + ": cannot advance " + *desc.revision + " past maximum revision");
                }
                if (revIt != changes.end()) {
                    const auto* reqRev = std::get_if<std::int64_t>(&revIt->second);
                    if (reqRev == nullptr || *reqRev != *nextRev) {
                        throw invalid(std::string(where) + ".set." + *desc.revision +
                                      " must advance by 1 to " + std::to_string(*nextRev));
                    }
                } else {
                    changes.emplace_back(revCol, Cell(*nextRev));
                }
            } else {
                const std::string currentRev = savesql::textOf(*stored, *desc.revision);
                if (revIt != changes.end()) {
                    const auto* reqRev = std::get_if<std::string>(&revIt->second);
                    const auto curMs = store::parseIsoMs(currentRev);
                    const auto reqMs = reqRev != nullptr ? store::parseIsoMs(*reqRev) : std::nullopt;
                    // N7: explicit revisions must be bounded ISO-8601 timestamps (<= 9999-12-31T23:59:59.999Z)
                    // and strictly advance BOTH chronologically and lexicographically.
                    bool strictlyAfter = (reqRev != nullptr && !reqRev->empty() && *reqRev > currentRev);
                    if (strictlyAfter) {
                        if (!reqMs) strictlyAfter = false;
                        else if (curMs && *reqMs <= *curMs) strictlyAfter = false;
                    }
                    if (!strictlyAfter) {
                        throw invalid(std::string(where) + ".set." + *desc.revision +
                                      " must be a bounded ISO-8601 timestamp strictly advancing past current revision");
                    }
                } else {
                    auto nextRev = store::tryNextIsoAfter(currentRev);
                    if (!nextRev) {
                        throw invalid(std::string(where) + ": cannot advance " + *desc.revision +
                                      " past unparseable or maximum revision " + currentRev);
                    }
                    changes.emplace_back(revCol, Cell(std::move(*nextRev)));
                }
            }
        }
    }

    // Legacy rows.write compatibility (D1 §1, D2 §5, CPP-130):
    // Document-table content updates bump monotonic integer `revision = revision + 1`
    // (never allowing caller jumps or INT64_MAX overflow), while non-content
    // nodetool_assets metadata writes never modify `revision`.
    bool bumpedLiveRevision = false;
    std::int64_t prevLiveRev = 0;
    std::int64_t nextLiveRev = 0;
    bool recordUndo = false;
    if (const auto ruIt = op.find("recordUndo"); ruIt != op.end() && !ruIt->is_null()) {
        if (!ruIt->is_boolean()) throw invalid(std::string(where) + ".recordUndo must be a boolean");
        recordUndo = ruIt->get<bool>();
    }
    if (desc.liveRevisionColumn) {
        if (const ColumnDescriptor* liveRevCol = desc.findColumn(*desc.liveRevisionColumn); liveRevCol != nullptr) {
            const auto liveIt = std::find_if(changes.begin(), changes.end(), [&](const auto& entry) {
                return entry.first->name == *desc.liveRevisionColumn;
            });
            if (isDocumentContentPatch(desc, *setIt)) {
                prevLiveRev = savesql::integerOf(*stored, *desc.liveRevisionColumn);
                const auto checkedNext = store::tryNextRevision(prevLiveRev);
                if (!checkedNext) {
                    throw invalid(std::string(where) + ": cannot advance " + *desc.liveRevisionColumn + " past maximum revision");
                }
                nextLiveRev = *checkedNext;
                if (liveIt != changes.end()) {
                    const auto* reqLive = std::get_if<std::int64_t>(&liveIt->second);
                    if (reqLive == nullptr || *reqLive != nextLiveRev) {
                        throw invalid(std::string(where) + ".set." + *desc.liveRevisionColumn +
                                      " cannot jump revision; expected " + std::to_string(nextLiveRev));
                    }
                } else {
                    changes.emplace_back(liveRevCol, Cell(nextLiveRev));
                }
                bumpedLiveRevision = true;
            } else if (liveIt != changes.end()) {
                throw invalid(std::string(where) + ".set." + *desc.liveRevisionColumn +
                              " is daemon-managed and cannot be modified by non-content writes");
            }
        }
    }

    // Stamp the table's declared writer column (e.g. last_writer_instance) when not explicitly set.
    if (desc.writer && !ctx.writerId.empty()) {
        const bool alreadySet = std::any_of(changes.begin(), changes.end(), [&](const auto& entry) {
            return entry.first->name == *desc.writer;
        });
        if (!alreadySet) {
            if (const ColumnDescriptor* writerCol = desc.findColumn(*desc.writer); writerCol != nullptr) {
                changes.emplace_back(writerCol, Cell(ctx.writerId));
            }
        }
    }

    std::string assignments;
    for (const auto& [col, _] : changes) {
        assignments += (assignments.empty() ? "" : ", ") + col->name + " = ?";
    }
    if (desc.findColumn(kRowVersion) != nullptr) {
        assignments += ", row_version = row_version + 1";
    }
    Statement upd(ctx.db, "UPDATE " + desc.table + " SET " + assignments + " WHERE id = ?");
    for (const auto& [_, cell] : changes) upd.cell(cell);
    upd.text(id);
    if (!upd.done()) refuseSqlWrite(ctx.db, desc, "update");

    const auto updated = loadOwned(ctx, desc, id);
    if (!updated) throw store::refuse(ErrorCode::Internal, "updated " + desc.kind + " row could not be read back");
    if (const auto canonical = documentlive::normalizeKind(desc.kind)) {
        const bool setsCleanHash = setIt->contains("file_hash") && (*setIt)["file_hash"].is_string() &&
                                   !(*setIt)["file_hash"].get_ref<const std::string&>().empty();
        const bool clearsPath = setIt->contains("file_path") && (*setIt)["file_path"].is_null();
        if (setsCleanHash || clearsPath) {
            Statement hasTable(ctx.db, "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'document_mutations'");
            if (hasTable.row()) {
                Statement delBase(ctx.db, "DELETE FROM document_mutations WHERE kind = ? AND document_id = ? AND mutation_id = ?");
                if (!delBase.text(std::string(documentlive::kPublishedFileBaselineKind))
                         .text(id)
                         .text(std::string(*canonical))
                         .done()) {
                    refuseSqlWrite(ctx.db, desc, "baseline clear");
                }
            }
        }
    }
    if (desc.kind == "workflow" && setIt->contains("graph")) {
        const std::string graphText = savesql::textOf(*updated, "graph");
        if (!graphText.empty() && !triggers::syncWorkflowTriggers(ctx.db, ctx.userId, id, graphText)) {
            throw store::refuse(ErrorCode::Internal,
                                std::string("failed to sync workflow triggers: ") + sqlite3_errmsg(ctx.db));
        }
    }
    if (bumpedLiveRevision) {
        const std::string updatedAt = savesql::textOf(*updated, "updated_at");
        const std::string canonical(documentlive::normalizeKind(desc.kind).value_or(desc.kind));
        // CPP-61: never leave a stale redo branch (or incompatible history) across a legacy content save.
        if (recordUndo) {
            (void)documentlive::clearRedoBranch(ctx.db, canonical, id);
        } else {
            (void)documentlive::clearUndoHistory(ctx.db, canonical, id);
        }
        documentlive::appendLegacyRevisionDelta(ctx.db, canonical, id, ctx.userId, prevLiveRev, nextLiveRev,
                                                ctx.mutationId, ctx.writerId, updatedAt);
        if (ctx.legacyPatches != nullptr) {
            std::optional<std::int64_t> sv;
            if (desc.schemaVersion) {
                const std::int64_t v = savesql::integerOf(*updated, *desc.schemaVersion);
                if (v > 0) sv = v;
            }
            ctx.legacyPatches->push_back(LegacyDocPatch{
                canonical,
                id,
                store::answeredProject(ctx.userId, savesql::textOf(*updated, "project_id")),
                prevLiveRev,
                nextLiveRev,
                updatedAt,
                sv,
            });
        }
    }
    maybeKeepWritten(ctx, desc, *updated, keepWritten);
    return rowJsonColumns(desc, *updated, returnColumns);
}

Json runDelete(const ExecCtx& ctx, const TableDescriptor& desc, const Ordered& op, std::string_view where,
               assetmanage::AssetReferenceCheck::Ids& deletedAssets, std::set<std::string>& undoGcProjects,
               std::unordered_set<std::string>& undoGcHashes) {
    const std::string id = textMember(op, "id");
    const auto whereIt = op.find("where");
    const bool hasId = !id.empty();
    const bool hasWhere = whereIt != op.end() && !whereIt->is_null();
    if (hasId == hasWhere) {
        throw invalid(std::string(where) + " delete must specify either id or where");
    }

    std::vector<std::string> targetIds;
    if (hasId) {
        const auto expected = parseExpect(desc, op, where, desc.revision.has_value());
        if (desc.revision.has_value()) {
            const bool hasRev = std::any_of(expected.begin(), expected.end(), [&](const auto& entry) {
                return entry.first->name == *desc.revision;
            });
            if (!hasRev) {
                throw invalid(std::string(where) + ".expect must include revision column " + *desc.revision + " for " + desc.kind);
            }
        }
        const auto stored = loadOwned(ctx, desc, id);
        if (!stored) throw store::refuse(ErrorCode::NotFound, desc.kind + " " + id + " not found");
        verifyExpect(desc, *stored, id, expected);
        targetIds.push_back(id);
    } else {
        if (desc.revision.has_value()) {
            throw invalid(std::string(where) + " filtered delete by where is not permitted on revisioned kind " + desc.kind +
                          "; delete by id with expect." + *desc.revision);
        }
        if (!whereIt->is_array() || whereIt->size() > kMaxFilters) {
            throw invalid(std::string(where) + ".where must be an array of at most " + std::to_string(kMaxFilters) + " filters");
        }
        if (op.contains("expect") && !op["expect"].is_null()) {
            throw invalid(std::string(where) + " delete with where cannot also specify expect");
        }
        std::string cond;
        std::vector<Cell> values;
        const auto addCond = [&](const std::string& expr, std::vector<Cell> bound = {}) {
            cond += (cond.empty() ? "" : " AND ") + expr;
            for (auto& b : bound) values.push_back(std::move(b));
        };
        if (desc.child) addCond("p.user_id = ?", {Cell(ctx.userId)});
        else if (desc.findColumn("user_id") != nullptr) addCond("t.user_id = ?", {Cell(ctx.userId)});

        for (std::size_t i = 0; i < whereIt->size(); ++i) {
            const Ordered& f = (*whereIt)[i];
            const std::string fWhere = std::string(where) + ".where[" + std::to_string(i) + "]";
            if (!f.is_object()) throw invalid(fWhere + " must be an object");
            const std::string colName = textMember(f, "column");
            const ColumnDescriptor* col = desc.findColumn(colName);
            if (col == nullptr) throw invalid(fWhere + ".column names unknown column " + colName);
            if (col->type == JsonText) throw invalid(fWhere + ".column cannot filter JSON column " + colName);
            const std::string fOp = textMember(f, "op");
            const auto valIt = f.find("value");
            const Ordered val = (valIt == f.end()) ? Ordered(nullptr) : *valIt;
            const std::string expr = "t." + col->name;
            if (fOp == "=" || fOp == "<" || fOp == ">") {
                addCond(expr + " " + fOp + " ?", {checkedCell(*col, val, fWhere + ".value", false)});
            } else if (fOp == "in") {
                if (!val.is_array() || val.size() > kMaxInValues) throw invalid(fWhere + ".value must be an array");
                if (val.empty()) {
                    addCond("0");
                } else {
                    std::string marks;
                    std::vector<Cell> cells;
                    for (const auto& item : val) {
                        cells.push_back(checkedCell(*col, item, fWhere + ".value", false));
                        marks += marks.empty() ? "?" : ", ?";
                    }
                    addCond(expr + " IN (" + marks + ")", std::move(cells));
                }
            } else if (fOp == "is null") {
                if (!val.is_null()) throw invalid(fWhere + " is null filter takes no value");
                addCond(expr + " IS NULL");
            } else {
                throw invalid(fWhere + ".op must be =, in, <, >, or is null");
            }
        }
        const std::string sql = "SELECT t.id" + fromOwned(desc) + (cond.empty() ? std::string() : " WHERE " + cond);
        Statement q(ctx.db, sql);
        for (const Cell& c : values) q.cell(c);
        while (q.row()) targetIds.push_back(savesql::textOf(q.all(), "id"));
        store::requireOk(ctx.db, q, "the delete query of " + desc.kind);
    }

    if (desc.kind == "asset") deletedAssets.insert(targetIds.begin(), targetIds.end());
    const bool hasProjectCol = desc.findColumn("project_id") != nullptr;
    for (const std::string& rowId : targetIds) {
        std::string rowProjectId;
        if (hasProjectCol) {
            Statement pq(ctx.db, "SELECT project_id FROM " + desc.table + " WHERE id = ? LIMIT 1");
            if (pq.text(rowId).row()) {
                rowProjectId = savesql::textOf(pq.all(), "project_id");
            }
        }
        for (const ChildCascade& child : desc.children) {
            if (child.table == "document_undo_entries") {
                std::string selSql = "SELECT kind, payload_format, forward_payload, inverse_payload FROM " +
                                     child.table + " WHERE " + child.column + " = ?";
                if (child.filterColumn && child.filterValue) {
                    selSql += " AND " + *child.filterColumn + " = ?";
                }
                Statement q(ctx.db, selSql);
                q.text(rowId);
                if (child.filterColumn && child.filterValue) q.text(*child.filterValue);
                std::optional<std::filesystem::path> blobBase;
                bool resolvedBase = false;
                while (q.row()) {
                    const Row r = q.all();
                    const std::string docKind = savesql::textOf(r, "kind");
                    const std::string fmt = savesql::textOf(r, "payload_format");
                    const std::filesystem::path* basePtr = nullptr;
                    if (fmt == "snapshot_ref" && (docKind == "image_document" || docKind == "sketch")) {
                        if (!resolvedBase) {
                            blobBase = documentlive::resolveUndoBlobBaseForDoc(ctx.db, ctx.userId, docKind, rowId);
                            resolvedBase = true;
                        }
                        if (blobBase) basePtr = &*blobBase;
                    }
                    documentlive::collectUndoRowBlobHashes(docKind, fmt, savesql::textOf(r, "forward_payload"),
                                                           savesql::textOf(r, "inverse_payload"), basePtr,
                                                           undoGcHashes);
                }
                store::requireOk(ctx.db, q, "child cascade undo blob scan");
            }
            if (child.filterColumn && child.filterValue) {
                Statement delChild(ctx.db, "DELETE FROM " + child.table + " WHERE " + child.column + " = ? AND " +
                                               *child.filterColumn + " = ?");
                if (!delChild.text(rowId).text(*child.filterValue).done()) refuseSqlWrite(ctx.db, desc, "child cascade delete");
            } else {
                Statement delChild(ctx.db, "DELETE FROM " + child.table + " WHERE " + child.column + " = ?");
                if (!delChild.text(rowId).done()) refuseSqlWrite(ctx.db, desc, "child cascade delete");
            }
            if (child.table == "document_undo_entries" && sqlite3_changes(ctx.db) > 0) {
                undoGcProjects.insert(store::answeredProject(ctx.userId, rowProjectId));
            }
        }
        // CPP-128: clean up canonical document_mutations (and self-owned asset live history) inside delete tx.
        if (desc.kind == "asset") {
            for (const char* histTable : {"document_undo_entries", "document_revision_deltas", "document_mutations"}) {
                Statement hasTable(ctx.db, "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?");
                if (!hasTable.text(histTable).row()) continue;
                if (std::string_view(histTable) == "document_undo_entries") {
                    Statement q(ctx.db, "SELECT kind, payload_format, forward_payload, inverse_payload "
                                        "FROM document_undo_entries "
                                        "WHERE kind IN ('model3d', 'text-document') AND document_id = ?");
                    q.text(rowId);
                    while (q.row()) {
                        const Row r = q.all();
                        documentlive::collectUndoRowBlobHashes(savesql::textOf(r, "kind"),
                                                               savesql::textOf(r, "payload_format"),
                                                               savesql::textOf(r, "forward_payload"),
                                                               savesql::textOf(r, "inverse_payload"),
                                                               nullptr, undoGcHashes);
                    }
                    store::requireOk(ctx.db, q, "asset live history undo blob scan");
                }
                Statement delHist(ctx.db, std::string("DELETE FROM ") + histTable +
                                              " WHERE kind IN ('model3d', 'text-document') AND document_id = ?");
                if (!delHist.text(rowId).done()) refuseSqlWrite(ctx.db, desc, "live history delete");
                if (std::string_view(histTable) == "document_undo_entries" && sqlite3_changes(ctx.db) > 0) {
                    undoGcProjects.insert(store::answeredProject(ctx.userId, rowProjectId));
                }
            }
        } else if (const auto canonical = documentlive::normalizeKind(desc.kind)) {
            Statement hasTable(ctx.db, "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'document_mutations'");
            if (hasTable.row()) {
                Statement delMut(ctx.db, "DELETE FROM document_mutations WHERE kind = ? AND document_id = ?");
                if (!delMut.text(std::string(*canonical)).text(rowId).done()) {
                    refuseSqlWrite(ctx.db, desc, "mutation replay delete");
                }
                Statement delBase(ctx.db, "DELETE FROM document_mutations WHERE kind = ? AND document_id = ? AND mutation_id = ?");
                if (!delBase.text(std::string(documentlive::kPublishedFileBaselineKind))
                         .text(rowId)
                         .text(std::string(*canonical))
                         .done()) {
                    refuseSqlWrite(ctx.db, desc, "baseline delete");
                }
            }
        }
        Statement del(ctx.db, "DELETE FROM " + desc.table + " WHERE id = ?");
        if (!del.text(rowId).done()) refuseSqlWrite(ctx.db, desc, "delete");
    }
    return {{"deleted", static_cast<std::int64_t>(targetIds.size())}, {"ids", targetIds}};
}

// Single or chunked op to atomically replace current asset reference rows for a document (N23, P2-NEW5).
Json runReplaceRefs(const ExecCtx& ctx, const Ordered& op, std::string_view where) {
    const TableDescriptor& refDesc = resolveDescriptor(ctx.registry, "document_ref", RowOperation::Delete, where);
    (void)resolveDescriptor(ctx.registry, "document_ref", RowOperation::Put, where);
    const TableDescriptor& setDesc = resolveDescriptor(ctx.registry, "document_ref_set", RowOperation::Delete, where);
    (void)resolveDescriptor(ctx.registry, "document_ref_set", RowOperation::Put, where);

    bool append = false;
    if (const auto appendIt = op.find("append"); appendIt != op.end() && !appendIt->is_null()) {
        if (!appendIt->is_boolean()) {
            throw invalid(std::string(where) + ".append must be a boolean");
        }
        append = appendIt->get<bool>();
    }

    const std::string docType = textMember(op, "replaceRefs");
    const std::string docId = textMember(op, "documentId");
    const std::string versionId = textMember(op, "versionId");
    const std::string contentHash = textMember(op, "contentHash");
    const std::string writtenAt = textMember(op, "writtenAt");
    if (docType.empty()) throw invalid(std::string(where) + ".replaceRefs must be a non-empty document type");
    if (docId.empty()) throw invalid(std::string(where) + ".documentId must be a non-empty string");
    if (versionId.empty()) throw invalid(std::string(where) + ".versionId must be a non-empty string");
    if (!append && contentHash.empty()) throw invalid(std::string(where) + ".contentHash must be a non-empty string");
    if (!append && writtenAt.empty()) throw invalid(std::string(where) + ".writtenAt must be a non-empty string");

    const std::string_view docTable = store::documentTable(docType);
    if (docTable.empty()) {
        throw invalid(std::string(where) + ".replaceRefs names an unknown document type: " + docType);
    }
    const TableDescriptor* docDesc = ctx.registry.findByTable(docTable);
    if (docDesc == nullptr) {
        throw invalid(std::string(where) + ".replaceRefs targets a document table not enabled in descriptors.json: " + docType);
    }
    if (!loadOwned(ctx, *docDesc, docId)) {
        throw store::refuse(ErrorCode::NotFound, docType + " " + docId + " not found");
    }

    const auto refsIt = op.find("refs");
    if (refsIt == op.end() || !refsIt->is_array()) {
        throw invalid(std::string(where) + ".refs must be an array of asset ids");
    }
    std::vector<std::string> uniqueRefs;
    uniqueRefs.reserve(refsIt->size());
    std::set<std::string> seenRefs;
    for (std::size_t i = 0; i < refsIt->size(); ++i) {
        const Ordered& item = (*refsIt)[i];
        if (!item.is_string() || item.get_ref<const std::string&>().empty() ||
            item.get_ref<const std::string&>().size() > kMaxShortText) {
            throw invalid(std::string(where) + ".refs[" + std::to_string(i) + "] must be a non-empty short string");
        }
        const std::string& assetId = item.get_ref<const std::string&>();
        if (seenRefs.insert(assetId).second) uniqueRefs.push_back(assetId);
    }

    std::vector<std::string> scopes{"viewer", "editor"};
    if (const auto scopesIt = op.find("scopes"); scopesIt != op.end() && !scopesIt->is_null()) {
        if (!scopesIt->is_array() || scopesIt->empty() || scopesIt->size() > 8) {
            throw invalid(std::string(where) + ".scopes must be a non-empty array of at most 8 scope names");
        }
        scopes.clear();
        std::set<std::string> seenScopes;
        for (std::size_t i = 0; i < scopesIt->size(); ++i) {
            const Ordered& s = (*scopesIt)[i];
            if (!s.is_string() || s.get_ref<const std::string&>().empty() ||
                s.get_ref<const std::string&>().size() > kMaxShortText) {
                throw invalid(std::string(where) + ".scopes[" + std::to_string(i) + "] must be a non-empty short string");
            }
            const std::string& scope = s.get_ref<const std::string&>();
            if (seenScopes.insert(scope).second) scopes.push_back(scope);
        }
    }

    if (!append) {
        {
            Statement delSets(ctx.db,
                              "DELETE FROM " + setDesc.table +
                                  " WHERE document_type = ? AND document_id = ? AND (version_id = '' OR version_id LIKE 'current:%')");
            if (!delSets.text(docType).text(docId).done()) refuseSqlWrite(ctx.db, setDesc, "delete");
        }
        {
            Statement delRefs(ctx.db,
                              "DELETE FROM " + refDesc.table +
                                  " WHERE document_type = ? AND document_id = ? AND (version_id = '' OR version_id LIKE 'current:%')");
            if (!delRefs.text(docType).text(docId).done()) refuseSqlWrite(ctx.db, refDesc, "delete");
        }
    }

    for (const std::string& assetId : uniqueRefs) {
        for (const std::string& scope : scopes) {
            // P3-NEW3: INSERT OR IGNORE makes overlapping append:true chunks idempotent
            // against the unique index on (document_type, document_id, scope, version_id, file).
            Statement insRef(ctx.db,
                             "INSERT OR IGNORE INTO " + refDesc.table +
                                 " (id, document_type, document_id, scope, version_id, file) VALUES (?, ?, ?, ?, ?, ?)");
            if (!insRef.text(transport::randomHex32())
                     .text(docType)
                     .text(docId)
                     .text(scope)
                     .text(versionId)
                     .text(assetId)
                     .done()) {
                refuseSqlWrite(ctx.db, refDesc, "insert");
            }
        }
    }
    if (!append) {
        Statement insSet(ctx.db,
                         "INSERT INTO " + setDesc.table +
                             " (id, document_type, document_id, version_id, content_hash, written_at) VALUES (?, ?, ?, ?, ?, ?)");
        if (!insSet.text(transport::randomHex32())
                 .text(docType)
                 .text(docId)
                 .text(versionId)
                 .text(contentHash)
                 .text(writtenAt)
                 .done()) {
            refuseSqlWrite(ctx.db, setDesc, "insert");
        }
    }
    return {{"documentType", docType},
            {"documentId", docId},
            {"versionId", versionId},
            {"refCount", static_cast<std::int64_t>(uniqueRefs.size())},
            {"append", append}};
}

Refusal withIndex(Refusal refusal, std::size_t index) {
    if (!refusal.error.data.is_object()) refusal.error.data = Json::object();
    refusal.error.data["index"] = index;
    return refusal;
}

void pruneDocumentMutations(sqlite3* db, const std::filesystem::path& database, const std::string& userId) {
    const auto pending = filebatch::pendingJournalMutations(database);
    if (!pending) return;
    std::vector<std::string> pinnedIds;
    for (const auto& [pKind, pDoc, pMut] : *pending) {
        if (pKind == filebatch::kRowsWriteMutationKind && pDoc == userId) {
            pinnedIds.push_back(pMut);
        }
    }
    std::string sql =
        "DELETE FROM document_mutations WHERE kind = ? AND document_id = ? AND id NOT IN ("
        "SELECT id FROM document_mutations WHERE kind = ? AND document_id = ? ORDER BY created_at DESC, id DESC LIMIT ?)";
    if (!pinnedIds.empty()) {
        sql += " AND mutation_id NOT IN (";
        for (std::size_t i = 0; i < pinnedIds.size(); ++i) {
            sql += (i == 0 ? "?" : ", ?");
        }
        sql += ")";
    }
    Statement prune(db, sql);
    prune.text(std::string(filebatch::kRowsWriteMutationKind))
        .text(userId)
        .text(std::string(filebatch::kRowsWriteMutationKind))
        .text(userId)
        .integer(kMutationsKeptPerUser);
    for (const std::string& pinned : pinnedIds) prune.text(pinned);
    (void)prune.done();
}

} // namespace

RowWriteOutcome run(sqlite3* db, const std::filesystem::path& database, const DescriptorRegistry& registry,
                    const FolderRoots& roots, const Request& request,
                    filebatch::StagedRegistry stagedRegistry,
                    std::shared_ptr<filebatch::Hooks> hooks,
                    PruneState* pruneState) {
    RowWriteOutcome outcome;
    std::optional<filebatch::PreparedBatch> preparedFiles;
    bool committed = false;
    auto rollbackFilesSafely = [&]() noexcept {
        if (committed || !preparedFiles) return;
        try {
            preparedFiles->rollbackApplied();
        } catch (...) { // NOLINT(bugprone-empty-catch): best-effort cleanup inside error path
        }
        preparedFiles.reset();
    };
    try {
        const Ordered body = request.input.empty() ? Ordered::object() : Ordered::parse(request.input, nullptr, false);
        if (!body.is_object()) throw invalid("rows.write input must be a JSON object");

        // Pre-validate write events and verify every stamped event fits inside the event frame
        // header bound before touching SQLite or files (N25), keeping heavy JSON parsing off the IO thread.
        std::vector<wire::ChangeEvent> events;
        if (const auto evIt = body.find("events"); evIt != body.end() && !evIt->is_null()) {
            auto parsed = wire::parseWriteEvents(Json::parse(evIt->dump()));
            if (!parsed) throw invalid(parsed.error().message);
            const auto bounds = wire::FrameBounds::afterWelcome(request.maxReplyBytes);
            for (std::size_t i = 0; i < parsed.value().size(); ++i) {
                wire::ChangeEvent stamped = parsed.value()[i];
                stamped.ownerId = request.userId;
                stamped.writerInstance = request.defaultWriterId;
                wire::EventFrame probe{std::numeric_limits<std::uint64_t>::max(),
                                       std::numeric_limits<std::uint64_t>::max(),
                                       std::numeric_limits<std::uint64_t>::max(),
                                       std::move(stamped)};
                if (auto encoded = wire::encodeFrame(wire::FrameType::Event, wire::toJson(probe), {}, bounds); !encoded) {
                    throw store::refuse(ErrorCode::TooLarge,
                                        "events[" + std::to_string(i) + "] cannot fit in an event frame: " + encoded.error().message,
                                        {{"index", i}, {"limit", wire::kMaxHeaderBytes}});
                }
            }
            events = std::move(parsed).value();
        }

        std::string mutationId;
        if (const auto it = body.find("mutationId"); it != body.end() && !it->is_null()) {
            if (!it->is_string() || it->get_ref<const std::string&>().empty()) {
                throw invalid("mutationId must be a non-empty string");
            }
            mutationId = it->get<std::string>();
        }
        std::string writerId = request.defaultWriterId;
        if (const auto it = body.find("writerId"); it != body.end() && !it->is_null()) {
            if (!it->is_string() || it->get_ref<const std::string&>().empty()) {
                throw invalid("writerId must be a non-empty string");
            }
            writerId = it->get<std::string>();
        }

        Ordered ops = Ordered::array();
        if (const auto it = body.find("ops"); it != body.end() && !it->is_null()) {
            if (!it->is_array() || it->size() > kMaxOps) {
                throw invalid("ops must be an array of at most " + std::to_string(kMaxOps) + " operations");
            }
            ops = *it;
        }

        std::vector<filebatch::FileOp> fileOps;
        if (const auto it = body.find("files"); it != body.end() && !it->is_null()) {
            auto parsed = filebatch::parseFileOps(Json::parse(it->dump()));
            if (!parsed) throw invalid(parsed.error().message);
            fileOps = std::move(parsed).value();
        }

        if (ops.empty() && fileOps.empty()) {
            throw invalid("rows.write requires at least one op or file operation");
        }

        savesql::Transaction tx(db);
        if (!tx.open()) throw store::refuse(ErrorCode::Busy, "the database is busy");

        // 1. Safe retry: check committed mutationId BEFORE running ops or checking files.
        if (!mutationId.empty()) {
            Statement known(db, "SELECT stripped_json FROM document_mutations WHERE kind = ? AND document_id = ? AND mutation_id = ?");
            if (known.text(std::string(filebatch::kRowsWriteMutationKind)).text(request.userId).text(mutationId).row()) {
                const Row row = known.all();
                outcome.replayed = true;
                outcome.result = Json{{"replayed", true}}.dump();
                outcome.payload = savesql::textOf(row, "stripped_json");
                return outcome;
            }
            store::requireOk(db, known, "the mutation replay lookup");
        }

        // 2. Execute all row operations inside the uncommitted transaction.
        std::vector<LegacyDocPatch> legacyPatches;
        const ExecCtx ctx{db, registry, request.userId, writerId, mutationId, &legacyPatches};
        Json results = Json::array();
        assetmanage::AssetReferenceCheck::Ids deletedAssets;
        std::set<std::string> undoGcProjects;
        std::unordered_set<std::string> undoGcHashes;
        for (std::size_t i = 0; i < ops.size(); ++i) {
            const Ordered& op = ops[i];
            const std::string where = "ops[" + std::to_string(i) + "]";
            try {
                if (!op.is_object()) throw invalid(where + " must be an object");
                const bool hasPut = op.contains("put");
                const bool hasPatch = op.contains("patch");
                const bool hasDelete = op.contains("delete");
                const bool hasCheck = op.contains("check");
                const bool hasReplaceRefs = op.contains("replaceRefs");
                const int verbs = (hasPut ? 1 : 0) + (hasPatch ? 1 : 0) + (hasDelete ? 1 : 0) +
                                  (hasCheck ? 1 : 0) + (hasReplaceRefs ? 1 : 0);
                if (verbs != 1) throw invalid(where + " must specify exactly one of put, patch, delete, check, or replaceRefs");

                if (hasPut) {
                    const TableDescriptor& desc = resolveDescriptor(registry, textMember(op, "put"), RowOperation::Put, where);
                    results.push_back(runPut(ctx, desc, op, where));
                } else if (hasPatch) {
                    const TableDescriptor& desc = resolveDescriptor(registry, textMember(op, "patch"), RowOperation::Patch, where);
                    results.push_back(runPatch(ctx, desc, op, where, false));
                } else if (hasDelete) {
                    const TableDescriptor& desc = resolveDescriptor(registry, textMember(op, "delete"), RowOperation::Delete, where);
                    results.push_back(runDelete(ctx, desc, op, where, deletedAssets, undoGcProjects, undoGcHashes));
                } else if (hasReplaceRefs) {
                    results.push_back(runReplaceRefs(ctx, op, where));
                } else {
                    const TableDescriptor& desc = resolveDescriptor(registry, textMember(op, "check"), RowOperation::Get, where);
                    results.push_back(runPatch(ctx, desc, op, where, true));
                }
            } catch (Refusal& refusal) {
                throw withIndex(std::move(refusal), i);
            }
        }

        // Enrich or synthesize ChangeEvents for document-table content patches (D2 §5, CPP-135, BE-42).
        // Keep DB `last_writer_instance` (`writerId`, which may carry a `userId:` prefix) separate from
        // event `writerInstance` (the raw editing/connection instance ID expected by change-feed watchers).
        const std::string& eventWriterInstance =
            !request.defaultWriterId.empty() ? request.defaultWriterId : writerId;
        std::set<std::pair<std::string, std::string>> enrichedKeys;
        for (const LegacyDocPatch& patch : legacyPatches) {
            const auto key = std::make_pair(patch.kind, patch.id);
            const bool alreadyEnriched = enrichedKeys.contains(key);
            bool matched = false;
            for (auto& ev : events) {
                const std::string_view evKind = documentlive::normalizeKind(ev.kind).value_or(ev.kind);
                if (evKind == patch.kind && ev.id == patch.id) {
                    ev.revision = wire::Revision{patch.updatedAt, patch.schemaVersion, patch.newRev};
                    if (!alreadyEnriched) {
                        ev.baseRev = patch.baseRev;
                    }
                    ev.deltaOmitted = true;
                    ev.transitionType = "legacy_save";
                    if (!mutationId.empty() && ev.mutationId.empty()) ev.mutationId = mutationId;
                    matched = true;
                }
            }
            if (!matched) {
                wire::ChangeEvent ev;
                ev.kind = patch.kind;
                ev.id = patch.id;
                ev.projectId = patch.projectId;
                ev.change = wire::Change::Updated;
                ev.revision = wire::Revision{patch.updatedAt, patch.schemaVersion, patch.newRev};
                ev.writerInstance = eventWriterInstance;
                ev.ownerId = request.userId;
                ev.baseRev = patch.baseRev;
                ev.mutationId = mutationId;
                ev.deltaOmitted = true;
                ev.transitionType = "legacy_save";
                events.push_back(std::move(ev));
            }
            enrichedKeys.insert(key);
        }
        if (!eventWriterInstance.empty()) {
            for (auto& ev : events) {
                if (ev.writerInstance.empty()) ev.writerInstance = eventWriterInstance;
            }
        }

        // CPP-136: re-validate event frame sizes AFTER enrichment and BEFORE file publication or SQLite commit.
        {
            const auto bounds = wire::FrameBounds::afterWelcome(request.maxReplyBytes);
            for (std::size_t i = 0; i < events.size(); ++i) {
                wire::ChangeEvent stamped = events[i];
                if (stamped.ownerId.empty()) stamped.ownerId = request.userId;
                if (stamped.writerInstance.empty()) stamped.writerInstance = eventWriterInstance;
                wire::EventFrame probe{std::numeric_limits<std::uint64_t>::max(),
                                       std::numeric_limits<std::uint64_t>::max(),
                                       std::numeric_limits<std::uint64_t>::max(),
                                       std::move(stamped)};
                if (auto encoded = wire::encodeFrame(wire::FrameType::Event, wire::toJson(probe), {}, bounds); !encoded) {
                    throw store::refuse(ErrorCode::TooLarge,
                                        "events[" + std::to_string(i) + "] cannot fit in an event frame after enrichment: " +
                                            encoded.error().message,
                                        {{"index", i}, {"limit", wire::kMaxHeaderBytes}});
                }
            }
        }

        // Use the final row state and refuse before publishing any file operations.
        (void)assetmanage::requireAssetsUnreferenced(db, request.userId, deletedAssets);

        // 3. Bound reply payload against maxReplyBytes BEFORE touching files or committing.
        std::string payload = Json{{"results", std::move(results)}}.dump();
        if (payload.size() > request.maxReplyBytes) {
            throw store::refuse(ErrorCode::TooLarge, "the answer of rows.write is above the payload limit, so nothing was written",
                                {{"limit", request.maxReplyBytes}});
        }

        // 4. Prepare durable file batch journal, verify roots & expectHash, and apply file ops.
        const bool needMutationRow = !mutationId.empty() || !fileOps.empty();
        const std::string mutKind = !mutationId.empty() ? std::string(filebatch::kRowsWriteMutationKind)
                                                        : std::string(filebatch::kSqlFileMutationKind);
        const std::string mutDocId = !mutationId.empty() ? request.userId : std::string(filebatch::kSqlPrivateDocId);
        const std::string mutId = !mutationId.empty() ? mutationId : transport::randomHex32();

        if (!fileOps.empty()) {
            auto prepared = filebatch::PreparedBatch::prepare(db, database, mutKind, mutDocId, mutId, fileOps, roots,
                                                              request.userId, std::move(stagedRegistry), hooks);
            if (auto* err = std::get_if<wire::WireError>(&prepared)) {
                throw Refusal(std::move(*err));
            }
            preparedFiles.emplace(std::get<filebatch::PreparedBatch>(std::move(prepared)));
            if (auto applyErr = preparedFiles->apply()) {
                preparedFiles.reset();
                throw Refusal(std::move(*applyErr));
            }
        }

        // 5. Record mutation row inside the same SQLite transaction.
        // ASTRA-R2-SVC-13: prune on the first successful mutation per user in a new store
        // (priorWrites == 0) and every kMutationPruneInterval successful mutations afterward,
        // so short sessions restarting before 64 writes still bound document_mutations.
        const std::uint64_t priorWrites = (pruneState != nullptr) ? pruneState->writesByUser[request.userId] : 0U;
        const bool shouldPrune = !mutationId.empty() &&
                                 (pruneState == nullptr || (priorWrites % kMutationPruneInterval) == 0U);
        if (needMutationRow) {
            const std::string now = store::nowIso();
            Statement insMut(db, "INSERT INTO document_mutations (id, kind, document_id, mutation_id, result_updated_at, schema_version, "
                                 "stripped_json, left_file_json, created_at) VALUES (?, ?, ?, ?, ?, 0, ?, NULL, ?)");
            if (!insMut.text(transport::randomHex32())
                     .text(mutKind)
                     .text(mutDocId)
                     .text(mutId)
                     .text(now)
                     .text(!mutationId.empty() ? payload : std::string("{}"))
                     .text(now)
                     .done()) {
                rollbackFilesSafely();
                throw store::refuse(ErrorCode::Internal, std::string("failed to record mutation: ") + sqlite3_errmsg(db));
            }
        }

        // When no file journal cleanup depends on post-commit confirmation, fold throttled
        // document_mutations pruning into the main transaction before commit so it piggybacks
        // on the single F_FULLFSYNC (D-PERF-2), isolated in a savepoint (best-effort, N12 safe).
        bool prunedThisCommit = false;
        if (shouldPrune && fileOps.empty()) {
            try {
                savesql::Savepoint sp(db);
                if (sp.open()) {
                    pruneDocumentMutations(db, database, request.userId);
                    sp.release();
                    prunedThisCommit = true;
                }
            } catch (...) { // NOLINT(bugprone-empty-catch): pruning old replay rows is best-effort
            }
            if (sqlite3_get_autocommit(db) != 0) {
                throw store::refuse(ErrorCode::Internal, "mutation prune rolled back the outer transaction");
            }
        }

        // 6. Durable SQLite COMMIT (WAL + synchronous=FULL + fullfsync=ON on macOS).
        if (sqlite3_get_autocommit(db) != 0) {
            rollbackFilesSafely();
            throw store::refuse(ErrorCode::Internal, "rows.write transaction closed unexpectedly before commit");
        }
        if (preparedFiles) preparedFiles->beforeCommit();
        if (!tx.commit()) {
            rollbackFilesSafely();
            throw store::refuse(ErrorCode::Internal, "rows.write commit failed: " + tx.commitError().message);
        }
        committed = true;

        // 7. Clean up durable journal & backups AFTER SQLite commit is durable.
        try {
            const bool cleanupDurable = !preparedFiles || preparedFiles->afterDurableCommit(db, mutationId.empty());
            preparedFiles.reset();

            // For file-bearing batches, prune only after post-commit journal cleanup is durable (N12).
            if (shouldPrune && !fileOps.empty() && cleanupDurable) {
                pruneDocumentMutations(db, database, request.userId);
                prunedThisCommit = true;
            }
            if (!undoGcProjects.empty() && !undoGcHashes.empty()) {
                (void)documentlive::sweepUnreferencedUndoBlobsForProjects(db, database, request.userId,
                                                                         undoGcProjects, {}, undoGcHashes);
            }
        } catch (...) { // NOLINT(bugprone-empty-catch): commit is already durable; journal cleanup & prune are best-effort
        }
        if (!mutationId.empty() && pruneState != nullptr && (!shouldPrune || prunedThisCommit)) {
            ++pruneState->writesByUser[request.userId];
        }

        outcome.result = Json{{"replayed", false}}.dump();
        outcome.payload = std::move(payload);
        outcome.events = std::move(events);
    } catch (Refusal& refusal) {
        rollbackFilesSafely();
        if (!committed && sqlite3_get_autocommit(db) == 0) (void)savesql::exec(db, "ROLLBACK");
        outcome.error = std::move(refusal.error);
    } catch (const nlohmann::json::exception& error) {
        rollbackFilesSafely();
        if (!committed && sqlite3_get_autocommit(db) == 0) (void)savesql::exec(db, "ROLLBACK");
        outcome.error = wire::WireError::make(ErrorCode::Internal, std::string("rows.write failed: ") + error.what());
    } catch (const std::exception& error) {
        rollbackFilesSafely();
        if (!committed && sqlite3_get_autocommit(db) == 0) (void)savesql::exec(db, "ROLLBACK");
        outcome.error = wire::WireError::make(ErrorCode::Internal, std::string("rows.write failed: ") + error.what());
    } catch (...) {
        rollbackFilesSafely();
        if (!committed && sqlite3_get_autocommit(db) == 0) (void)savesql::exec(db, "ROLLBACK");
        outcome.error = wire::WireError::make(ErrorCode::Internal, "rows.write failed with an unknown exception");
    }
    return outcome;
}

} // namespace nodetool::daemon::server::genericwrite
