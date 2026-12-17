#pragma once

#include <sqlite3.h>

#include <cstddef>
#include <cstdint>
#include <map>
#include <memory>
#include <optional>
#include <string>
#include <variant>

// The SQLite handles of the native save path (save_store.cpp, save_files.cpp):
// RAII over the C API (rule 6). Every type here belongs to the save store's
// worker thread and is never shared.
namespace nodetool::daemon::server::savesql {

// One column value: NULL, INTEGER, REAL or TEXT.
using Cell = std::variant<std::nullptr_t, std::int64_t, double, std::string>;
// One row by column name. A value.
using Row = std::map<std::string, Cell, std::less<>>;

struct DbClose {
    void operator()(sqlite3* db) const noexcept { (void)sqlite3_close_v2(db); }
};
// Owns one connection. The save store holds it, its worker closes it.
using Db = std::unique_ptr<sqlite3, DbClose>;

inline bool exec(sqlite3* db, const char* sql) { return sqlite3_exec(db, sql, nullptr, nullptr, nullptr) == SQLITE_OK; }

// One prepared statement. Worker thread only. Finalized in the destructor.
class Statement {
public:
    Statement(sqlite3* db, const std::string& sql) {
        if (sqlite3_prepare_v2(db, sql.c_str(), -1, &m_raw, nullptr) != SQLITE_OK) m_raw = nullptr;
    }
    Statement(const Statement&) = delete;
    Statement& operator=(const Statement&) = delete;
    ~Statement() { (void)sqlite3_finalize(m_raw); }

    Statement& text(const std::string& value) {
        if (m_raw != nullptr) (void)sqlite3_bind_text(m_raw, ++m_index, value.c_str(), static_cast<int>(value.size()), SQLITE_TRANSIENT);
        return *this;
    }
    Statement& integer(std::int64_t value) {
        if (m_raw != nullptr) (void)sqlite3_bind_int64(m_raw, ++m_index, value);
        return *this;
    }
    Statement& cell(const Cell& value) {
        if (m_raw == nullptr) return *this;
        if (const auto* number = std::get_if<std::int64_t>(&value)) return integer(*number);
        if (const auto* string = std::get_if<std::string>(&value)) return text(*string);
        if (const auto* real = std::get_if<double>(&value)) (void)sqlite3_bind_double(m_raw, ++m_index, *real);
        else (void)sqlite3_bind_null(m_raw, ++m_index);
        return *this;
    }
    bool row() { return m_raw != nullptr && (m_rc = sqlite3_step(m_raw)) == SQLITE_ROW; }
    bool done() { return m_raw != nullptr && (m_rc = sqlite3_step(m_raw)) == SQLITE_DONE; }
    // Whether the statement did not compile, or its last step ended with an SQL error and not with a row or the end.
    bool failed() const noexcept { return m_raw == nullptr || (m_rc != SQLITE_ROW && m_rc != SQLITE_DONE && m_rc != SQLITE_OK); }
    Cell column(int index) const {
        switch (sqlite3_column_type(m_raw, index)) {
        case SQLITE_NULL: return nullptr;
        case SQLITE_INTEGER: return static_cast<std::int64_t>(sqlite3_column_int64(m_raw, index));
        case SQLITE_FLOAT: return sqlite3_column_double(m_raw, index);
        default: break;
        }
        const auto* value = sqlite3_column_text(m_raw, index);
        // NOLINTNEXTLINE(cppcoreguidelines-pro-type-reinterpret-cast): SQLite text is UTF-8 bytes
        return std::string(reinterpret_cast<const char*>(value), static_cast<std::size_t>(sqlite3_column_bytes(m_raw, index)));
    }
    // The current row with every column of the statement.
    Row all() const {
        Row out;
        const int count = sqlite3_column_count(m_raw);
        for (int i = 0; i < count; ++i) out.emplace(sqlite3_column_name(m_raw, i), column(i));
        return out;
    }

private:
    sqlite3_stmt* m_raw = nullptr;
    int m_index = 0;
    int m_rc = SQLITE_OK;
};

// The text of a column, or "" for NULL and for a column the row lacks.
inline std::string textOf(const Row& row, std::string_view column) {
    const auto it = row.find(column);
    if (it == row.end()) return {};
    if (const auto* string = std::get_if<std::string>(&it->second)) return *string;
    if (const auto* number = std::get_if<std::int64_t>(&it->second)) return std::to_string(*number);
    return {};
}
inline std::optional<std::string> optionalText(const Row& row, std::string_view column) {
    const auto it = row.find(column);
    if (it == row.end() || std::holds_alternative<std::nullptr_t>(it->second)) return std::nullopt;
    return textOf(row, column);
}
inline std::int64_t integerOf(const Row& row, std::string_view column) {
    const auto it = row.find(column);
    if (it == row.end()) return 0;
    if (const auto* number = std::get_if<std::int64_t>(&it->second)) return *number;
    if (const auto* real = std::get_if<double>(&it->second)) return static_cast<std::int64_t>(*real);
    return 0;
}
inline Cell cellOf(const Row& row, std::string_view column) {
    const auto it = row.find(column);
    return it == row.end() ? Cell(nullptr) : it->second;
}

// Captured SQLite error from a failed COMMIT before ROLLBACK overwrites it (N26).
struct CommitError {
    int errcode = SQLITE_OK;
    int extendedErrcode = SQLITE_OK;
    std::string message;
};

// One write transaction. Rolls back unless commit() ran.
class Transaction {
public:
    explicit Transaction(sqlite3* db) : m_db(db), m_open(exec(db, "BEGIN IMMEDIATE")) {}
    Transaction(const Transaction&) = delete;
    Transaction& operator=(const Transaction&) = delete;
    ~Transaction() {
        if (m_open) (void)exec(m_db, "ROLLBACK");
    }
    bool open() const noexcept { return m_open; }
    bool commit() {
        if (!m_open) return false;
        m_open = false;
        if (exec(m_db, "COMMIT")) return true;
        // N26: capture original COMMIT error before ROLLBACK replaces sqlite3_errcode with SQLITE_OK.
        m_error.errcode = sqlite3_errcode(m_db);
        m_error.extendedErrcode = sqlite3_extended_errcode(m_db);
        const char* rawMsg = sqlite3_errmsg(m_db);
        m_error.message = rawMsg != nullptr ? std::string(rawMsg) : std::string("SQLite commit failed");
        if (sqlite3_get_autocommit(m_db) == 0) (void)exec(m_db, "ROLLBACK");
        return false;
    }
    const CommitError& commitError() const noexcept { return m_error; }

private:
    sqlite3* m_db;
    bool m_open;
    CommitError m_error;
};

// One savepoint inside a transaction. Rolls back to it unless release() ran.
class Savepoint {
public:
    explicit Savepoint(sqlite3* db) : m_db(db), m_open(exec(db, "SAVEPOINT save_snapshot")) {}
    Savepoint(const Savepoint&) = delete;
    Savepoint& operator=(const Savepoint&) = delete;
    ~Savepoint() {
        if (m_open) (void)exec(m_db, "ROLLBACK TO save_snapshot; RELEASE save_snapshot");
    }
    bool open() const noexcept { return m_open; }
    void release() {
        if (m_open) (void)exec(m_db, "RELEASE save_snapshot");
        m_open = false;
    }

private:
    sqlite3* m_db;
    bool m_open;
};

} // namespace nodetool::daemon::server::savesql
