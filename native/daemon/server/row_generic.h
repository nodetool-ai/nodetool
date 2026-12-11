#pragma once

#include "descriptor_registry.h"
#include "generic_write_store.h"
#include "store_common.h"

#include <cstdint>
#include <optional>
#include <span>
#include <string>
#include <string_view>

// The generic row operations of gap C14 (sidecar.md 4.2, daemon.md 7.2):
// rows.put, rows.patch, rows.batch and the `where` and `order` of rows.list
// for the kinds that have a descriptor. A descriptor names the table, the
// columns with the check of each value, the owner and the project scope of a
// kind. The daemon knows no state of a generation: TypeScript owns every
// transition (R7). Constant tables and free functions with no mutable state:
// each function runs on the thread that owns the connection it is given.
namespace nodetool::daemon::server::rowgeneric {

// How a value travels on the wire and how the column stores it.
enum class ColumnType : std::uint8_t {
    Text,     // a string
    Integer,  // a JSON integer
    Real,     // a JSON number
    Boolean,  // true or false, stored as 1 or 0
    JsonText, // any JSON value, stored as its JSON.stringify text. JSON null is NULL.
};

// One column of a descriptor: the Drizzle declaration in packages/models/src/schema/.
struct Column {
    std::string_view name;
    ColumnType type = ColumnType::Text;
    // NOT NULL in the Drizzle schema. The daemon checks it: an old table can lack the constraint.
    bool notNull = false;
    // The Drizzle default, which a put stores for an absent column, as a Drizzle insert does.
    // Text for a Text column, decimal digits for an Integer or Boolean column.
    std::optional<std::string_view> fallback = std::nullopt;
    // The id, the owner, the project or a parent link. A patch cannot change it.
    bool fixed = false;
    // A short text: an id, a timestamp, a status or a type name. A write refuses
    // a longer value than the daemon allows. `order` takes a short text column
    // or a number column, so every cursor of a page stays inside its bound.
    bool shortText = false;
};

// One row kind over one table of the server.
struct Descriptor {
    std::string_view kind;
    std::string_view table;
    std::span<const Column> columns;
    // A child kind: its `generation_id` names the prediction it belongs to,
    // which holds the owner and the project of the child.
    bool child = false;
    // A sibling link of a child: the column and the kind of the row of the same
    // generation it names (`attempt_id` of an output). Empty: none.
    std::string_view link;
    std::string_view linkKind;
};

// Null for a kind with no descriptor.
const Descriptor* descriptor(std::string_view kind) noexcept;
// True for rows.put, rows.patch and rows.batch.
bool serves(std::string_view method) noexcept;

// The read procedures of descriptor-backed kinds on the read store.
inline constexpr std::string_view kListProcedure = "generic.list";
inline constexpr std::string_view kGetProcedure = "generic.get";

// Runs rows.put, rows.patch or rows.batch in one write transaction on the
// write connection `db`. `input` is the JSON body, with `scope` for a limited
// session (5.4). The answered row, or `{rows}` of a batch, is the payload. An
// answer above `maxReplyBytes`, the payload limit of the session, is
// `too_large` before the commit, so the write changes no row.
// When `registry` is provided, every operation is checked against the runtime
// descriptor allowlist.
RowWriteOutcome write(sqlite3* db, const std::string& userId, std::string_view method, const std::string& input,
                      std::uint64_t maxReplyBytes, const DescriptorRegistry* registry = nullptr);

// One page of rows.list for a descriptor-backed kind: `{rows, next}`. `input`
// holds kind, where, order, limit, cursor and columns. With `columns`, each
// row holds those columns and the id. Throws store::Refusal.
store::Json list(sqlite3* db, const std::string& userId, const store::Json& input, const store::Scope& scope,
                 const DescriptorRegistry* registry = nullptr);

// One row of rows.get for a descriptor-backed kind, or null when not found.
// Throws store::Refusal.
store::Json get(sqlite3* db, const std::string& userId, const store::Json& input, const store::Scope& scope,
                const DescriptorRegistry* registry = nullptr);

} // namespace nodetool::daemon::server::rowgeneric
