#pragma once

#include "row_write_store.h"
#include "save_json.h"
#include "save_sql.h"
#include "store_common.h"

#include <cstdint>
#include <filesystem>
#include <initializer_list>
#include <optional>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

// What the files of the row write store share (row_write_store.cpp,
// row_write_entities.cpp, row_write_projects.cpp). Free functions and values
// with no state: each runs on the thread that owns the connection it is given.
namespace nodetool::daemon::server::rowwrites::detail {

using savejson::Ordered;
using savesql::Cell;
using store::Json;
using store::Row;
using Columns = std::vector<std::pair<std::string, Cell>>;

// One write on its way through the store. The references outlive the call.
struct Call {
    sqlite3* db;
    const std::filesystem::path& database;
    const std::string& userId;
    // The input in the key order the caller sent, which a stored JSON column keeps.
    const Ordered& input;
    const store::Scope& scope;
    // The payload limit of the session (4.2).
    std::uint64_t maxReplyBytes;
};

// The answer of a write as its payload text. A write measures it before its
// commit: an answer above the session's payload limit refuses the write with
// too_large, so no refusal follows a stored write (4.2). `reserve` counts the
// bytes the answer can gain after the commit.
std::string measured(const Call& call, const Json& answer, std::uint64_t reserve = 0);
// The outcome that answers `payload`, the text measured() returned.
RowWriteOutcome answered(std::string payload);

// The refusal of an input that the schema of `procedure` does not accept ("chat.threads.create").
store::Refusal invalidInput(std::string_view procedure);
// Refuses a project outside the scope: "<what> is in a project outside the granted scope".
void requireScope(const Call& call, const std::string& projectId, std::string_view what);
// The save guard of the models: a row names the loose bucket or a live project of its owner.
void guardProject(sqlite3* db, const std::string& userId, const std::string& projectId);
// One statement of a write, with its values. An SQL error refuses the write.
void execute(sqlite3* db, const std::string& sql, std::initializer_list<std::string> values = {});
// INSERT. An SQL error or a taken key refuses the write.
void insert(sqlite3* db, std::string_view table, const Columns& columns);
// 32 lowercase hexadecimal characters (isFullResourceId of the protocol).
bool isFullId(std::string_view id) noexcept;

// The checks of a Zod object schema on one member. `nullable` also admits null.
// An absent member passes every check but `required`.
bool isString(const Ordered& object, const char* key, bool required = false, bool nullable = false, std::size_t min = 0,
              std::size_t max = SIZE_MAX);
bool isStringArray(const Ordered& object, const char* key, bool nullable = false);
bool isObjectOrAbsent(const Ordered& object, const char* key, bool nullable = false);
// A string member, or nullopt when it is absent, null or not a string.
std::optional<std::string> member(const Ordered& object, const char* key);
// A string member that the schema check has passed. Any other value is the refusal of a bad input.
std::string text(const Ordered& object, const char* key, std::string_view procedure);
Cell textOrNull(const Ordered& object, const char* key);
// The row of `table` that the owner names with a full or a short id. Nullopt: no such row.
std::optional<Row> owned(sqlite3* db, const std::string& table, const std::string& userId, const std::string& id);

// row_write_entities.cpp
RowWriteOutcome entityUpsert(const Call& call);
RowWriteOutcome entityUpdate(const Call& call);
RowWriteOutcome entityRemove(const Call& call);
// row_write_projects.cpp
RowWriteOutcome projectUpdate(const Call& call);
RowWriteOutcome projectRemove(const Call& call);
// kEnsurePersonal: the owner's Personal project. A row it makes gives one `created` event.
RowWriteOutcome projectEnsurePersonal(const Call& call);

} // namespace nodetool::daemon::server::rowwrites::detail
