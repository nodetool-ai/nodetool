#include "sql_store.h"

#include "nodetool/daemon/transport.h"
#include "nodetool/daemon/wire/frame.h"

#include <sqlite3.h>

#include <algorithm>
#include <array>
#include <atomic>
#include <cctype>
#include <chrono>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <cstdlib>
#include <limits>
#include <mutex>
#include <string>
#include <thread>
#include <utility>
#include <vector>

namespace nodetool::daemon::server {

// Shared between SqlStore (IO thread) and its write worker thread.
// `cancelledGen` is atomic for lock-free observation in SQLite progress/busy
// handlers (N18); all compound transitions and other members are guarded by `mutex`.
struct SqlStore::LeaseControl {
    struct OpenOptions {
        std::filesystem::path database;
        std::optional<std::string> vfsName;
        bool createIfMissing = false;
        bool enableSqliteVec = false;
    };

    OpenOptions openOptions;                     // immutable after SqlStore::open()
    std::mutex mutex;
    sqlite3* db = nullptr;                       // non-owning; cleared by worker before db closes
    std::uint64_t activeGen = 0;                 // lease generation currently open on worker
    std::atomic<std::uint64_t> cancelledGen{0};  // highest generation cancelled by IO thread
    std::uint64_t committingGen = 0;             // synchronized commit point (N5)
    bool inStatement = false;                    // true while worker is inside prepare/step for activeGen
    bool retired = false;                        // true if rollback recovery could not reopen db
};

namespace {

using Json = nlohmann::json;
using wire::ErrorCode;
using wire::WireError;

// ---- UTF-8 sanitization for SQLite TEXT & column names (N6) ----------------

// Replaces any invalid UTF-8 byte sequences with U+FFFD (\xEF\xBF\xBD) so JSON
// serialization never throws on non-UTF-8 SQLite TEXT values.
std::string sanitizeUtf8(std::string_view input) {
    auto isCont = [](unsigned char b) noexcept { return (b & 0xC0U) == 0x80U; };
    std::string out;
    bool dirty = false;
    std::size_t i = 0;
    const std::size_t n = input.size();
    while (i < n) {
        const unsigned char b0 = static_cast<unsigned char>(input[i]);
        std::size_t len = 0;
        if (b0 < 0x80U) {
            len = 1;
        } else if (b0 >= 0xC2U && b0 <= 0xDFU && i + 1 < n && isCont(static_cast<unsigned char>(input[i + 1]))) {
            len = 2;
        } else if (b0 >= 0xE0U && b0 <= 0xEFU && i + 2 < n) {
            const unsigned char b1 = static_cast<unsigned char>(input[i + 1]);
            const unsigned char b2 = static_cast<unsigned char>(input[i + 2]);
            const bool validLead = (b0 == 0xE0U ? (b1 >= 0xA0U && b1 <= 0xBFU)
                                                : (b0 == 0xEDU ? (b1 >= 0x80U && b1 <= 0x9FU) : isCont(b1)));
            if (validLead && isCont(b2)) len = 3;
        } else if (b0 >= 0xF0U && b0 <= 0xF4U && i + 3 < n) {
            const unsigned char b1 = static_cast<unsigned char>(input[i + 1]);
            const unsigned char b2 = static_cast<unsigned char>(input[i + 2]);
            const unsigned char b3 = static_cast<unsigned char>(input[i + 3]);
            const bool validLead = (b0 == 0xF0U ? (b1 >= 0x90U && b1 <= 0xBFU)
                                                : (b0 == 0xF4U ? (b1 >= 0x80U && b1 <= 0x8FU) : isCont(b1)));
            if (validLead && isCont(b2) && isCont(b3)) len = 4;
        }
        if (len > 0) {
            if (dirty) out.append(input.data() + i, len);
            i += len;
        } else {
            if (!dirty) {
                dirty = true;
                out.reserve(n + 8);
                out.append(input.data(), i);
            }
            out.append("\xEF\xBF\xBD", 3);
            ++i;
        }
    }
    return dirty ? out : std::string(input);
}

std::string dumpJsonSafe(const Json& value) {
    return value.dump(-1, ' ', false, Json::error_handler_t::replace);
}

// Verifies that the wire Response frame header carrying `result` fits within
// wire::kMaxHeaderBytes (1 MiB) using the worst-case uint64 request id.
bool responseHeaderFits(const Json& result) {
    const Json envelope = wire::toJson(wire::Response{std::numeric_limits<std::uint64_t>::max(), result, std::nullopt});
    return dumpJsonSafe(envelope).size() <= wire::kMaxHeaderBytes;
}

// ---- generation-scoped cancellation progress & busy handlers (N18) ---------

// Worker thread only. Registers SQLite progress and busy handlers so lease
// cancellation is observed even if sqlite3_interrupt() landed before SQLite
// entered step, or while waiting on a SQLite lock.
class ExecutionCancelGuard {
public:
    ExecutionCancelGuard(sqlite3* db, std::shared_ptr<SqlStore::LeaseControl> control, std::uint64_t generation)
        : m_db(db),
          m_control(std::move(control)),
          m_generation(generation),
          m_deadline(std::chrono::steady_clock::now() + std::chrono::seconds(30)) {
        sqlite3_progress_handler(m_db, 100, &progressCallback, this);
        (void)sqlite3_busy_handler(m_db, &busyCallback, this);
    }
    ExecutionCancelGuard(const ExecutionCancelGuard&) = delete;
    ExecutionCancelGuard& operator=(const ExecutionCancelGuard&) = delete;
    ~ExecutionCancelGuard() {
        sqlite3_progress_handler(m_db, 0, nullptr, nullptr);
        (void)sqlite3_busy_timeout(m_db, 30000);
    }

    [[nodiscard]] bool isCancelled() const noexcept {
        return m_control && m_control->cancelledGen.load(std::memory_order_acquire) >= m_generation;
    }

private:
    static int progressCallback(void* ud) noexcept {
        const auto* self = static_cast<const ExecutionCancelGuard*>(ud);
        return self->isCancelled() ? 1 : 0;
    }
    static int busyCallback(void* ud, int /*count*/) {
        const auto* self = static_cast<const ExecutionCancelGuard*>(ud);
        if (self->isCancelled() || std::chrono::steady_clock::now() >= self->m_deadline) return 0;
        std::this_thread::sleep_for(std::chrono::milliseconds(5));
        return self->isCancelled() ? 0 : 1;
    }

    sqlite3* m_db;
    std::shared_ptr<SqlStore::LeaseControl> m_control;
    std::uint64_t m_generation;
    std::chrono::steady_clock::time_point m_deadline;
};

// ---- base64 codec for {"$blob": "<base64>"} --------------------------------

std::string base64Encode(const unsigned char* data, std::size_t size) {
    static constexpr char kAlphabet[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    std::string out;
    out.reserve(((size + 2) / 3) * 4);
    for (std::size_t i = 0; i < size; i += 3) {
        const std::uint32_t a = data[i];
        const std::uint32_t b = (i + 1 < size) ? data[i + 1] : 0;
        const std::uint32_t c = (i + 2 < size) ? data[i + 2] : 0;
        const std::uint32_t triple = (a << 16U) | (b << 8U) | c;
        out.push_back(kAlphabet[(triple >> 18U) & 0x3FU]);
        out.push_back(kAlphabet[(triple >> 12U) & 0x3FU]);
        out.push_back(i + 1 < size ? kAlphabet[(triple >> 6U) & 0x3FU] : '=');
        out.push_back(i + 2 < size ? kAlphabet[triple & 0x3FU] : '=');
    }
    return out;
}

int base64Value(unsigned char c) noexcept {
    if (c >= 'A' && c <= 'Z') return c - 'A';
    if (c >= 'a' && c <= 'z') return c - 'a' + 26;
    if (c >= '0' && c <= '9') return c - '0' + 52;
    if (c == '+') return 62;
    if (c == '/') return 63;
    return -1;
}

std::optional<std::vector<std::uint8_t>> base64Decode(std::string_view input) {
    if (input.empty()) return std::vector<std::uint8_t>{};
    if (input.size() % 4 != 0) return std::nullopt;
    std::vector<std::uint8_t> out;
    out.reserve((input.size() / 4) * 3);
    for (std::size_t i = 0; i < input.size(); i += 4) {
        const unsigned char c0 = static_cast<unsigned char>(input[i]);
        const unsigned char c1 = static_cast<unsigned char>(input[i + 1]);
        const unsigned char c2 = static_cast<unsigned char>(input[i + 2]);
        const unsigned char c3 = static_cast<unsigned char>(input[i + 3]);
        const int v0 = base64Value(c0);
        const int v1 = base64Value(c1);
        if (v0 < 0 || v1 < 0) return std::nullopt;
        const bool pad2 = (c2 == '=');
        const bool pad3 = (c3 == '=');
        if (pad2 && !pad3) return std::nullopt;
        if ((pad2 || pad3) && i + 4 != input.size()) return std::nullopt;
        const int v2 = pad2 ? 0 : base64Value(c2);
        const int v3 = pad3 ? 0 : base64Value(c3);
        if (v2 < 0 || v3 < 0) return std::nullopt;
        if (pad2 && (v1 & 0x0F) != 0) return std::nullopt;
        if (!pad2 && pad3 && (v2 & 0x03) != 0) return std::nullopt;
        const std::uint32_t triple = (static_cast<std::uint32_t>(v0) << 18U) |
                                     (static_cast<std::uint32_t>(v1) << 12U) |
                                     (static_cast<std::uint32_t>(v2) << 6U) |
                                     static_cast<std::uint32_t>(v3);
        out.push_back(static_cast<std::uint8_t>((triple >> 16U) & 0xFFU));
        if (!pad2) out.push_back(static_cast<std::uint8_t>((triple >> 8U) & 0xFFU));
        if (!pad3) out.push_back(static_cast<std::uint8_t>(triple & 0xFFU));
    }
    return out;
}

// ---- authorizer & SQL guards (N16 & N17) -----------------------------------

bool iequalsAscii(const char* a, std::string_view b) noexcept {
    if (a == nullptr) return false;
    std::size_t i = 0;
    for (; a[i] != '\0' && i < b.size(); ++i) {
        if (std::tolower(static_cast<unsigned char>(a[i])) != std::tolower(static_cast<unsigned char>(b[i]))) return false;
    }
    return a[i] == '\0' && i == b.size();
}

int sqlAuthorizer(void* /*ud*/, int action, const char* arg1, const char* arg2, const char* dbName, const char* /*trigger*/) noexcept {
    switch (action) {
    case SQLITE_ATTACH:
    case SQLITE_DETACH:
    case SQLITE_TRANSACTION:
    case SQLITE_SAVEPOINT:
    case SQLITE_REINDEX: // N17: arg1 is an index name, not a table name; deny REINDEX on RPC surface.
        return SQLITE_DENY;
    case SQLITE_PRAGMA:
        // SQLite's built-in FTS5 engine prepares `PRAGMA "main".data_version`
        // internally inside fts5IndexDataVersion() on reads and trigger writes.
        // Allow only that read-only form (no value argument, main schema).
        if (arg1 != nullptr && iequalsAscii(arg1, "data_version") && arg2 == nullptr &&
            (dbName == nullptr || iequalsAscii(dbName, "main"))) {
            return SQLITE_OK;
        }
        return SQLITE_DENY;
    case SQLITE_FUNCTION:
        if (iequalsAscii(arg2, "load_extension")) return SQLITE_DENY;
        return SQLITE_OK;
    default:
        break;
    }

    const char* table = nullptr;
    bool isRead = false;
    switch (action) {
    case SQLITE_READ:
        table = arg1;
        isRead = true;
        break;
    case SQLITE_INSERT:
    case SQLITE_UPDATE:
    case SQLITE_DELETE:
    case SQLITE_CREATE_TABLE:
    case SQLITE_CREATE_TEMP_TABLE:
    case SQLITE_DROP_TABLE:
    case SQLITE_DROP_TEMP_TABLE:
    case SQLITE_CREATE_VTABLE:
    case SQLITE_DROP_VTABLE:
    case SQLITE_ANALYZE:
        table = arg1;
        break;
    case SQLITE_ALTER_TABLE:
    case SQLITE_CREATE_INDEX:
    case SQLITE_CREATE_TEMP_INDEX:
    case SQLITE_DROP_INDEX:
    case SQLITE_DROP_TEMP_INDEX:
    case SQLITE_CREATE_TRIGGER:
    case SQLITE_CREATE_TEMP_TRIGGER:
    case SQLITE_DROP_TRIGGER:
    case SQLITE_DROP_TEMP_TRIGGER:
        table = arg2;
        break;
    default:
        break;
    }

    if (table != nullptr) {
        // N16: deny all caller SQL access (reads & writes) to secrets and daemon-owned retry/recovery tables.
        if (iequalsAscii(table, "nodetool_secrets") ||
            iequalsAscii(table, "document_mutations") ||
            iequalsAscii(table, "recovery_copies")) {
            return SQLITE_DENY;
        }
        if (!isRead && (iequalsAscii(table, "_nodetool_migrations") || iequalsAscii(table, "_nodetool_migration_lock"))) {
            return SQLITE_DENY;
        }
    }
    return SQLITE_OK;
}

// RAII guard installing sqlAuthorizer around prepare/step on one worker thread.
class SqlAuthorizerGuard {
public:
    explicit SqlAuthorizerGuard(sqlite3* db) : m_db(db) {
        (void)sqlite3_db_config(m_db, SQLITE_DBCONFIG_ENABLE_LOAD_EXTENSION, 0, nullptr);
        (void)sqlite3_set_authorizer(m_db, &sqlAuthorizer, nullptr);
    }
    SqlAuthorizerGuard(const SqlAuthorizerGuard&) = delete;
    SqlAuthorizerGuard& operator=(const SqlAuthorizerGuard&) = delete;
    ~SqlAuthorizerGuard() { (void)sqlite3_set_authorizer(m_db, nullptr, nullptr); }

private:
    sqlite3* m_db;
};

// Skips leading whitespace and SQL comments (-- line, /* block */).
std::string_view skipSqlTrivia(std::string_view sql) noexcept {
    while (!sql.empty()) {
        if (std::isspace(static_cast<unsigned char>(sql.front())) != 0) {
            sql.remove_prefix(1);
            continue;
        }
        if (sql.starts_with("--")) {
            const auto nl = sql.find('\n');
            if (nl == std::string_view::npos) return {};
            sql.remove_prefix(nl + 1);
            continue;
        }
        if (sql.starts_with("/*")) {
            const auto end = sql.find("*/", 2);
            if (end == std::string_view::npos) return {};
            sql.remove_prefix(end + 2);
            continue;
        }
        break;
    }
    return sql;
}

bool isVacuumStatement(std::string_view sql) noexcept {
    const std::string_view rest = skipSqlTrivia(sql);
    if (rest.size() < 6) return false;
    static constexpr std::string_view kVacuum = "vacuum";
    for (std::size_t i = 0; i < 6; ++i) {
        if (std::tolower(static_cast<unsigned char>(rest[i])) != kVacuum[i]) return false;
    }
    if (rest.size() == 6) return true;
    const unsigned char next = static_cast<unsigned char>(rest[6]);
    return std::isalnum(next) == 0 && next != '_';
}

bool hasTrailingSql(const char* tail) noexcept {
    if (tail == nullptr) return false;
    std::string_view rest = skipSqlTrivia(tail);
    while (!rest.empty() && rest.front() == ';') {
        rest.remove_prefix(1);
        rest = skipSqlTrivia(rest);
    }
    return !rest.empty();
}

// ---- SQLite statement RAII & error builders --------------------------------

struct FinalizeStmt {
    void operator()(sqlite3_stmt* stmt) const noexcept { (void)sqlite3_finalize(stmt); }
};
using StmtPtr = std::unique_ptr<sqlite3_stmt, FinalizeStmt>;

WireError makeSqlError(int errcode, int extendedErrcode, std::string message, bool transactionClosed = false,
                       std::optional<std::size_t> index = std::nullopt) {
    message = sanitizeUtf8(message);
    Json data = {{"errcode", errcode}, {"extendedErrcode", extendedErrcode}, {"message", message}};
    if (transactionClosed) data["transactionClosed"] = true;
    if (index) data["index"] = *index;
    return WireError::make(ErrorCode::SqlError, std::move(message), std::move(data));
}

WireError makeSqlError(sqlite3* db, bool transactionClosed = false, std::optional<std::size_t> index = std::nullopt) {
    const int errcode = sqlite3_errcode(db);
    const int extended = sqlite3_extended_errcode(db);
    const char* rawMsg = sqlite3_errmsg(db);
    return makeSqlError(errcode, extended, rawMsg != nullptr ? std::string(rawMsg) : std::string("SQLite error"),
                        transactionClosed, index);
}

WireError makeSqlError(const savesql::CommitError& err, bool transactionClosed = false) {
    return makeSqlError(err.errcode, err.extendedErrcode, err.message, transactionClosed);
}

// ---- value codec -----------------------------------------------------------

std::optional<WireError> bindValue(sqlite3_stmt* stmt, int bindIndex, const Json& value) {
    int rc = SQLITE_OK;
    if (value.is_null()) {
        rc = sqlite3_bind_null(stmt, bindIndex);
    } else if (value.is_boolean()) {
        rc = sqlite3_bind_int64(stmt, bindIndex, value.get<bool>() ? 1 : 0);
    } else if (value.is_number_unsigned()) {
        const auto u = value.get<std::uint64_t>();
        if (u > static_cast<std::uint64_t>(std::numeric_limits<std::int64_t>::max())) {
            return WireError::make(ErrorCode::Validation, "SQL integer parameter exceeds int64 range");
        }
        rc = sqlite3_bind_int64(stmt, bindIndex, static_cast<std::int64_t>(u));
    } else if (value.is_number_integer()) {
        rc = sqlite3_bind_int64(stmt, bindIndex, value.get<std::int64_t>());
    } else if (value.is_number_float()) {
        const double d = value.get<double>();
        if (!std::isfinite(d)) return WireError::make(ErrorCode::Validation, "SQL float parameter must be finite");
        rc = sqlite3_bind_double(stmt, bindIndex, d);
    } else if (value.is_string()) {
        const std::string& s = value.get_ref<const std::string&>();
        rc = sqlite3_bind_text(stmt, bindIndex, s.data(), static_cast<int>(s.size()), SQLITE_TRANSIENT);
    } else if (value.is_object() && value.size() == 1 && value.contains("$blob") && value["$blob"].is_string()) {
        auto decoded = base64Decode(value["$blob"].get_ref<const std::string&>());
        if (!decoded) return WireError::make(ErrorCode::Validation, "invalid base64 in SQL $blob parameter");
        static constexpr unsigned char kEmptyBlob = 0;
        const void* ptr = decoded->empty() ? static_cast<const void*>(&kEmptyBlob) : static_cast<const void*>(decoded->data());
        rc = sqlite3_bind_blob(stmt, bindIndex, ptr, static_cast<int>(decoded->size()), SQLITE_TRANSIENT);
    } else {
        return WireError::make(ErrorCode::Validation, "unsupported SQL parameter value type");
    }
    if (rc != SQLITE_OK) {
        return WireError::make(ErrorCode::Validation, "failed to bind SQL parameter at index " + std::to_string(bindIndex));
    }
    return std::nullopt;
}

Json readColumnValue(sqlite3_stmt* stmt, int col) {
    switch (sqlite3_column_type(stmt, col)) {
    case SQLITE_NULL:
        return nullptr;
    case SQLITE_INTEGER:
        return static_cast<std::int64_t>(sqlite3_column_int64(stmt, col));
    case SQLITE_FLOAT: {
        const double d = sqlite3_column_double(stmt, col);
        return std::isfinite(d) ? Json(d) : Json(nullptr);
    }
    case SQLITE_TEXT: {
        const unsigned char* text = sqlite3_column_text(stmt, col);
        const int bytes = sqlite3_column_bytes(stmt, col);
        // NOLINTNEXTLINE(cppcoreguidelines-pro-type-reinterpret-cast): SQLite text is UTF-8 bytes
        const std::string_view raw(text != nullptr ? reinterpret_cast<const char*>(text) : "",
                                   static_cast<std::size_t>(std::max(bytes, 0)));
        // N6: replace invalid UTF-8 sequences with U+FFFD so JSON serialization never throws.
        return sanitizeUtf8(raw);
    }
    case SQLITE_BLOB: {
        const auto* blob = static_cast<const unsigned char*>(sqlite3_column_blob(stmt, col));
        const int bytes = sqlite3_column_bytes(stmt, col);
        const std::size_t size = static_cast<std::size_t>(std::max(bytes, 0));
        return Json{{"$blob", (blob != nullptr && size > 0) ? base64Encode(blob, size) : std::string()}};
    }
    default:
        return nullptr;
    }
}

struct StatementResult {
    std::optional<WireError> error;
    std::vector<std::string> columns;
    bool hasColumns = false;
    Json rows = Json::array();
    std::int64_t changes = 0;
    std::int64_t lastInsertRowid = 0;
};

StatementResult executeStatement(sqlite3* db, const std::string& sql, const Json& params, bool requireReadOnly,
                                 std::optional<std::size_t> batchIndex = std::nullopt) {
    StatementResult out;
    if (sql.empty()) {
        out.error = WireError::make(ErrorCode::Validation, "sql must be a non-empty string");
        return out;
    }
    if (!params.is_null() && !params.is_array()) {
        out.error = WireError::make(ErrorCode::Validation, "params must be an array");
        return out;
    }
    if (isVacuumStatement(sql)) {
        out.error = makeSqlError(SQLITE_AUTH, SQLITE_AUTH, "VACUUM is not authorized", false, batchIndex);
        return out;
    }

    const SqlAuthorizerGuard guard(db);
    sqlite3_stmt* raw = nullptr;
    const char* tail = nullptr;
    const int prepRc = sqlite3_prepare_v2(db, sql.c_str(), static_cast<int>(sql.size()), &raw, &tail);
    StmtPtr stmt(raw);
    if (prepRc != SQLITE_OK) {
        out.error = makeSqlError(db, false, batchIndex);
        return out;
    }
    if (!stmt) {
        out.error = WireError::make(ErrorCode::Validation, "sql contains no executable statement");
        return out;
    }
    if (hasTrailingSql(tail)) {
        out.error = WireError::make(ErrorCode::Validation, "only one SQL statement per call is allowed");
        return out;
    }
    if (requireReadOnly && sqlite3_stmt_readonly(stmt.get()) == 0) {
        out.error = makeSqlError(SQLITE_READONLY, SQLITE_READONLY, "sql.query only allows read-only statements", false, batchIndex);
        return out;
    }

    const int expectedParams = sqlite3_bind_parameter_count(stmt.get());
    const std::size_t providedParams = params.is_array() ? params.size() : 0;
    if (expectedParams < 0 || providedParams != static_cast<std::size_t>(expectedParams)) {
        Json data = batchIndex ? Json{{"index", *batchIndex}} : Json(nullptr);
        out.error = WireError::make(
            ErrorCode::Validation,
            "SQL statement expects " + std::to_string(std::max(expectedParams, 0)) + " parameter(s), got " +
                std::to_string(providedParams),
            std::move(data));
        return out;
    }

    if (params.is_array()) {
        for (std::size_t i = 0; i < params.size(); ++i) {
            if (auto bindErr = bindValue(stmt.get(), static_cast<int>(i + 1), params[i])) {
                out.error = std::move(*bindErr);
                return out;
            }
        }
    }

    const int colCount = sqlite3_column_count(stmt.get());
    out.hasColumns = colCount > 0;
    if (out.hasColumns) {
        out.columns.reserve(static_cast<std::size_t>(colCount));
        for (int c = 0; c < colCount; ++c) {
            const char* name = sqlite3_column_name(stmt.get(), c);
            out.columns.push_back(sanitizeUtf8(name != nullptr ? std::string_view(name) : std::string_view()));
        }
    }

    int stepRc = SQLITE_DONE;
    while ((stepRc = sqlite3_step(stmt.get())) == SQLITE_ROW) {
        if (!out.hasColumns) continue;
        Json row = Json::array();
        for (int c = 0; c < colCount; ++c) row.push_back(readColumnValue(stmt.get(), c));
        out.rows.push_back(std::move(row));
    }
    if (stepRc != SQLITE_DONE) {
        out.error = makeSqlError(db, false, batchIndex);
        return out;
    }
    out.changes = sqlite3_changes64(db);
    out.lastInsertRowid = sqlite3_last_insert_rowid(db);
    return out;
}

std::optional<WireError> extractSqlAndParams(const Json& input, std::string& sql, Json& params) {
    if (!input.is_object()) return WireError::make(ErrorCode::Validation, "SQL params must be a JSON object");
    const auto sqlIt = input.find("sql");
    if (sqlIt == input.end() || !sqlIt->is_string() || sqlIt->get_ref<const std::string&>().empty()) {
        return WireError::make(ErrorCode::Validation, "sql must be a non-empty string");
    }
    sql = sqlIt->get<std::string>();
    const auto paramsIt = input.find("params");
    if (paramsIt == input.end() || paramsIt->is_null()) {
        params = Json::array();
    } else if (!paramsIt->is_array()) {
        return WireError::make(ErrorCode::Validation, "params must be an array");
    } else {
        params = *paramsIt;
    }
    return std::nullopt;
}

void maybeDelayBeforeSqlCommit(const std::shared_ptr<filebatch::Hooks>& hooks) {
#if defined(NODETOOL_DAEMON_TEST_HOOKS)
    if (!hooks) return;
    std::string failOp;
    {
        std::lock_guard lock(hooks->mutex);
        if (hooks->failOp.starts_with("delay_before_commit:")) {
            failOp = std::move(hooks->failOp);
            hooks->failOp.clear();
        }
    }
    if (!failOp.empty()) {
        const long ms = std::strtol(failOp.c_str() + 20, nullptr, 10);
        if (ms > 0) std::this_thread::sleep_for(std::chrono::milliseconds(ms));
    }
#else
    (void)hooks;
#endif
}

// Worker thread only. Closes a wedged SQLite connection (after clearing
// control->db under control->mutex so the IO thread never interrupts a closing
// handle) and attempts to reopen a clean connection with the original options.
bool recoverConnection(store::Db& db, const std::shared_ptr<SqlStore::LeaseControl>& control) {
    {
        std::lock_guard lock(control->mutex);
        control->db = nullptr;
    }
    db.reset();
    const auto& opts = control->openOptions;
    std::string reopenErr;
    store::Db fresh = store::openDb(opts.database, false, &reopenErr,
                                    opts.vfsName ? opts.vfsName->c_str() : nullptr,
                                    opts.createIfMissing, opts.enableSqliteVec);
    if (!fresh) {
        std::lock_guard lock(control->mutex);
        control->retired = true;
        return false;
    }
    (void)sqlite3_busy_timeout(fresh.get(), 30000);
    (void)sqlite3_db_config(fresh.get(), SQLITE_DBCONFIG_ENABLE_LOAD_EXTENSION, 0, nullptr);
    db = std::move(fresh);
    {
        std::lock_guard lock(control->mutex);
        control->db = db.get();
        control->retired = false;
    }
    return true;
}

// Worker thread only. If `db` is in an open transaction, runs ROLLBACK and
// verifies both the return code and sqlite3_get_autocommit(). If rollback fails
// or leaves a transaction open, reopens or retires the connection and returns
// the captured error.
std::optional<WireError> rollbackOrRecover(store::Db& db, const std::shared_ptr<SqlStore::LeaseControl>& control,
                                           const std::shared_ptr<filebatch::Hooks>& hooks = nullptr) {
    if (!db) {
        return WireError::make(ErrorCode::Internal, "SQL store connection was retired after a rollback failure");
    }
    if (sqlite3_get_autocommit(db.get()) != 0) {
        return std::nullopt;
    }
    bool ok = false;
    {
#if defined(NODETOOL_DAEMON_TEST_HOOKS)
        struct RollbackFaultGuard {
            sqlite3* conn = nullptr;
            bool active = false;
            RollbackFaultGuard(sqlite3* c, const std::shared_ptr<filebatch::Hooks>& h) : conn(c) {
                if (conn != nullptr && h && h->consumeFailOp("sql_rollback")) {
                    // Triggers real SQLITE_INTERRUPT during ROLLBACK, leaving autocommit == 0.
                    sqlite3_progress_handler(conn, 1, [](void*) -> int { return 1; }, nullptr);
                    active = true;
                }
            }
            RollbackFaultGuard(const RollbackFaultGuard&) = delete;
            RollbackFaultGuard& operator=(const RollbackFaultGuard&) = delete;
            ~RollbackFaultGuard() {
                if (active && conn != nullptr) sqlite3_progress_handler(conn, 0, nullptr, nullptr);
            }
        };
        const RollbackFaultGuard faultGuard(db.get(), hooks);
#else
        (void)hooks;
#endif
        ok = savesql::exec(db.get(), "ROLLBACK");
    }
    const bool stillOpen = (sqlite3_get_autocommit(db.get()) == 0);
    if (ok && !stillOpen) {
        return std::nullopt;
    }
    WireError err = !ok ? makeSqlError(db.get(), true)
                        : WireError::make(ErrorCode::Internal, "SQL rollback did not restore autocommit");
    if (!recoverConnection(db, control)) {
        err.message += " (connection retired after reopen failed)";
    }
    return err;
}

WireError retiredConnectionError() {
    return WireError::make(ErrorCode::Internal, "SQL store connection was retired after a rollback failure");
}

// Worker thread only. Executes one single savepoint statement without allowing
// multi-statement SQL execution.
bool execSingleStatement(sqlite3* db, const std::string& stmtSql) {
    sqlite3_stmt* raw = nullptr;
    const char* tail = nullptr;
    if (sqlite3_prepare_v2(db, stmtSql.c_str(), static_cast<int>(stmtSql.size()), &raw, &tail) != SQLITE_OK) {
        return false;
    }
    StmtPtr stmt(raw);
    if (!stmt || hasTrailingSql(tail)) return false;
    return sqlite3_step(stmt.get()) == SQLITE_DONE;
}

} // namespace

namespace sqlstore {

std::optional<WireError> validateDatabaseSelector(const Json& params, bool vectorsConfigured) {
    if (!params.is_object()) return std::nullopt;
    const auto it = params.find("database");
    if (it == params.end() || it->is_null()) return std::nullopt;
    if (!it->is_string()) return WireError::make(ErrorCode::Validation, "database must be \"main\" or \"vectors\"");
    const std::string& name = it->get_ref<const std::string&>();
    if (name == "main") return std::nullopt;
    if (name == "vectors") {
        if (!vectorsConfigured) return WireError::make(ErrorCode::Unsupported, "vector database is not configured");
        return std::nullopt;
    }
    return WireError::make(ErrorCode::Validation, "database must be \"main\" or \"vectors\"");
}

bool isValidSavepointName(std::string_view name) noexcept {
    if (name.empty() || name.size() > 128) return false;
    const unsigned char first = static_cast<unsigned char>(name.front());
    if (!((first >= 'a' && first <= 'z') || (first >= 'A' && first <= 'Z') || first == '_')) return false;
    return std::all_of(name.begin() + 1, name.end(), [](char ch) {
        const unsigned char c = static_cast<unsigned char>(ch);
        return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '_';
    });
}

SqlOutcome runReadQuery(sqlite3* db, const Json& params, std::uint64_t maxReplyBytes) {
    SqlOutcome outcome;
    try {
        std::string sql;
        Json bindParams;
        if (auto err = extractSqlAndParams(params, sql, bindParams)) {
            outcome.error = std::move(*err);
            return outcome;
        }
        StatementResult res = executeStatement(db, sql, bindParams, true);
        if (res.error) {
            outcome.error = std::move(*res.error);
            return outcome;
        }
        std::string body = dumpJsonSafe(res.rows);
        if (body.size() > maxReplyBytes) {
            outcome.error = WireError::make(ErrorCode::TooLarge, "the SQL result is above the payload limit", {{"limit", maxReplyBytes}});
            return outcome;
        }
        Json header = {{"columns", std::move(res.columns)}};
        if (!responseHeaderFits(header)) {
            outcome.error = WireError::make(ErrorCode::TooLarge, "the SQL result header is above the 1 MiB frame limit",
                                            {{"limit", wire::kMaxHeaderBytes}});
            return outcome;
        }
        outcome.result = std::move(header);
        outcome.payload = std::move(body);
    } catch (const std::exception& e) {
        outcome.error = WireError::make(ErrorCode::Internal, std::string("SQL read failed: ") + e.what());
    } catch (...) {
        outcome.error = WireError::make(ErrorCode::Internal, "SQL read failed with an unknown exception");
    }
    return outcome;
}

namespace {

std::optional<WireError> validateMutationKind(std::string_view kind, std::string_view method) {
    if (kind.empty()) {
        return WireError::make(ErrorCode::Validation, std::string(method) + " requires a non-empty kind");
    }
    if (kind.starts_with("__")) {
        return WireError::make(ErrorCode::Validation, "mutation kind must not start with '__'");
    }
    return std::nullopt;
}

std::optional<std::string> requireNonEmptyString(const Json& params, const char* key, std::string_view method,
                                                 std::optional<WireError>& errorOut) {
    if (!params.is_object()) {
        errorOut = WireError::make(ErrorCode::Validation, std::string(method) + " params must be a JSON object");
        return std::nullopt;
    }
    const auto it = params.find(key);
    if (it == params.end() || !it->is_string() || it->get_ref<const std::string&>().empty()) {
        errorOut = WireError::make(ErrorCode::Validation, std::string(method) + " requires a non-empty " + key);
        return std::nullopt;
    }
    return it->get<std::string>();
}

} // namespace

SqlOutcome runMutationsFind(sqlite3* db, const Json& params) {
    SqlOutcome outcome;
    try {
        std::optional<WireError> err;
        const auto kind = requireNonEmptyString(params, "kind", "mutations.find", err);
        if (err) { outcome.error = std::move(*err); return outcome; }
        if (auto kindErr = validateMutationKind(*kind, "mutations.find")) {
            outcome.error = std::move(*kindErr);
            return outcome;
        }
        const auto documentId = requireNonEmptyString(params, "documentId", "mutations.find", err);
        if (err) { outcome.error = std::move(*err); return outcome; }
        const auto mutationId = requireNonEmptyString(params, "mutationId", "mutations.find", err);
        if (err) { outcome.error = std::move(*err); return outcome; }

        savesql::Statement query(
            db, "SELECT result_updated_at, schema_version, left_file_json, result_digest FROM document_mutations "
                "WHERE kind = ? AND document_id = ? AND mutation_id = ?");
        if (query.text(*kind).text(*documentId).text(*mutationId).row()) {
            const auto row = query.all();
            Json leftFile = nullptr;
            const auto leftOpt = savesql::optionalText(row, "left_file_json");
            if (leftOpt && !leftOpt->empty()) {
                Json parsed = Json::parse(*leftOpt, nullptr, false);
                if (parsed.is_object()) leftFile = std::move(parsed);
            }
            outcome.result = {
                {"found", true},
                {"updatedAt", sanitizeUtf8(savesql::textOf(row, "result_updated_at"))},
                {"schemaVersion", savesql::integerOf(row, "schema_version")},
                {"leftFile", std::move(leftFile)},
            };
            if (const auto digestOpt = savesql::optionalText(row, "result_digest"); digestOpt.has_value()) {
                outcome.result["digest"] = sanitizeUtf8(*digestOpt);
            }
        } else if (query.failed()) {
            outcome.error = makeSqlError(db);
        } else {
            outcome.result = {{"found", false}};
        }
    } catch (const std::exception& e) {
        outcome.error = WireError::make(ErrorCode::Internal, std::string("mutations.find failed: ") + e.what());
    } catch (...) {
        outcome.error = WireError::make(ErrorCode::Internal, "mutations.find failed with an unknown exception");
    }
    return outcome;
}

SqlOutcome runMutationsWrite(sqlite3* db, const std::filesystem::path& database, std::string_view method, const Json& params) {
    SqlOutcome outcome;
    try {
        std::optional<WireError> err;
        const auto kind = requireNonEmptyString(params, "kind", method, err);
        if (err) { outcome.error = std::move(*err); return outcome; }
        if (auto kindErr = validateMutationKind(*kind, method)) {
            outcome.error = std::move(*kindErr);
            return outcome;
        }
        const auto documentId = requireNonEmptyString(params, "documentId", method, err);
        if (err) { outcome.error = std::move(*err); return outcome; }

        if (method == "mutations.record") {
            const auto mutationId = requireNonEmptyString(params, "mutationId", method, err);
            if (err) { outcome.error = std::move(*err); return outcome; }
            const auto updatedAt = requireNonEmptyString(params, "updatedAt", method, err);
            if (err) { outcome.error = std::move(*err); return outcome; }

            std::int64_t schemaVersion = 0;
            if (const auto it = params.find("schemaVersion"); it != params.end() && !it->is_null()) {
                if (!it->is_number_integer()) {
                    outcome.error = WireError::make(ErrorCode::Validation, "mutations.record schemaVersion must be an integer");
                    return outcome;
                }
                schemaVersion = it->get<std::int64_t>();
            }

            std::optional<std::string> leftFileJson;
            if (const auto it = params.find("leftFile"); it != params.end() && !it->is_null()) {
                if (!it->is_object()) {
                    outcome.error = WireError::make(ErrorCode::Validation, "mutations.record leftFile must be an object or null");
                    return outcome;
                }
                leftFileJson = dumpJsonSafe(*it);
            }

            std::optional<std::string> resultDigest;
            if (const auto it = params.find("digest"); it != params.end() && !it->is_null()) {
                if (!it->is_string()) {
                    outcome.error = WireError::make(ErrorCode::Validation, "mutations.record digest must be a string or null");
                    return outcome;
                }
                resultDigest = it->get<std::string>();
            }

            std::string createdAt;
            if (const auto it = params.find("createdAt"); it != params.end() && !it->is_null()) {
                if (!it->is_string() || it->get_ref<const std::string&>().empty()) {
                    outcome.error = WireError::make(ErrorCode::Validation, "mutations.record createdAt must be a non-empty string");
                    return outcome;
                }
                createdAt = it->get<std::string>();
            } else {
                createdAt = store::nowIso();
            }

            savesql::Statement insert(
                db, "INSERT INTO document_mutations (id, kind, document_id, mutation_id, result_updated_at, "
                    "schema_version, stripped_json, left_file_json, result_digest, created_at) "
                    "VALUES (?, ?, ?, ?, ?, ?, '[]', ?, ?, ?)");
            insert.text(transport::randomHex32())
                .text(*kind)
                .text(*documentId)
                .text(*mutationId)
                .text(*updatedAt)
                .integer(schemaVersion);
            if (leftFileJson) insert.text(*leftFileJson);
            else insert.cell(savesql::Cell(nullptr));
            if (resultDigest) insert.text(*resultDigest);
            else insert.cell(savesql::Cell(nullptr));
            if (!insert.text(createdAt).done()) {
                outcome.error = makeSqlError(db);
                return outcome;
            }
            outcome.result = Json::object();
            return outcome;
        }

        if (method == "mutations.removeDocument") {
            savesql::Statement del(db, "DELETE FROM document_mutations WHERE kind = ? AND document_id = ?");
            if (!del.text(*kind).text(*documentId).done()) {
                outcome.error = makeSqlError(db);
                return outcome;
            }
            outcome.result = {{"deleted", sqlite3_changes(db)}};
            return outcome;
        }

        if (method == "mutations.prune") {
            std::string beforeIso;
            if (const auto it = params.find("beforeIso"); it != params.end() && !it->is_null()) {
                if (!it->is_string() || it->get_ref<const std::string&>().empty()) {
                    outcome.error = WireError::make(ErrorCode::Validation, "mutations.prune beforeIso must be a non-empty string");
                    return outcome;
                }
                beforeIso = it->get<std::string>();
            } else if (const auto it2 = params.find("before"); it2 != params.end() && !it2->is_null()) {
                if (!it2->is_string() || it2->get_ref<const std::string&>().empty()) {
                    outcome.error = WireError::make(ErrorCode::Validation, "mutations.prune before must be a non-empty string");
                    return outcome;
                }
                beforeIso = it2->get<std::string>();
            } else {
                outcome.error = WireError::make(ErrorCode::Validation, "mutations.prune requires beforeIso");
                return outcome;
            }

            std::int64_t keepLimit = 32;
            const auto parseLimit = [&](const char* key) -> bool {
                const auto it = params.find(key);
                if (it == params.end() || it->is_null()) return true;
                if (!it->is_number_integer() || it->get<std::int64_t>() < 0) {
                    outcome.error = WireError::make(ErrorCode::Validation,
                                                    std::string("mutations.prune ") + key + " must be a non-negative integer");
                    return false;
                }
                keepLimit = it->get<std::int64_t>();
                return true;
            };
            if (!parseLimit("limit") || !parseLimit("keep")) return outcome;

            // N12: inspect pending journals AND unconfirmed .cleanup-pending markers before pruning.
            // If the journal directory cannot be inspected, skip pruning safely rather than deleting
            // any potentially live commit marker.
            const auto pending = filebatch::pendingJournalMutations(database);
            if (!pending) {
                outcome.result = {{"deleted", 0}};
                return outcome;
            }

            std::vector<filebatch::PendingMutationKey> nonInternalPending;
            std::vector<std::string> docPendingMutIds;
            for (const auto& entry : *pending) {
                const auto& [pKind, pDocId, pMutId] = entry;
                if (!pKind.starts_with("__")) {
                    nonInternalPending.push_back(entry);
                    if (pKind == *kind && pDocId == *documentId) docPendingMutIds.push_back(pMutId);
                }
            }

            std::int64_t totalDeleted = 0;
            {
                std::string oldSql = "DELETE FROM document_mutations WHERE substr(kind, 1, 2) <> '__' AND created_at < ?";
                for (std::size_t i = 0; i < nonInternalPending.size(); ++i) {
                    oldSql += " AND NOT (kind = ? AND document_id = ? AND mutation_id = ?)";
                }
                savesql::Statement delOld(db, oldSql);
                delOld.text(beforeIso);
                for (const auto& [pKind, pDocId, pMutId] : nonInternalPending) {
                    delOld.text(pKind).text(pDocId).text(pMutId);
                }
                if (!delOld.done()) {
                    outcome.error = makeSqlError(db);
                    return outcome;
                }
                totalDeleted += sqlite3_changes(db);
            }
            {
                std::string extraSql = "DELETE FROM document_mutations WHERE kind = ? AND document_id = ?";
                for (std::size_t i = 0; i < docPendingMutIds.size(); ++i) {
                    extraSql += " AND mutation_id != ?";
                }
                extraSql += " AND id NOT IN (SELECT id FROM document_mutations WHERE kind = ? AND document_id = ? "
                            "ORDER BY created_at DESC, id DESC LIMIT ?)";
                savesql::Statement delExtra(db, extraSql);
                delExtra.text(*kind).text(*documentId);
                for (const auto& pMutId : docPendingMutIds) delExtra.text(pMutId);
                delExtra.text(*kind).text(*documentId).integer(keepLimit);
                if (!delExtra.done()) {
                    outcome.error = makeSqlError(db);
                    return outcome;
                }
                totalDeleted += sqlite3_changes(db);
            }
            outcome.result = {{"deleted", totalDeleted}};
            return outcome;
        }

        outcome.error = WireError::make(ErrorCode::Unsupported, "unknown mutations method " + std::string(method));
    } catch (const std::exception& e) {
        outcome.error = WireError::make(ErrorCode::Internal, std::string(method) + " failed: " + e.what());
    } catch (...) {
        outcome.error = WireError::make(ErrorCode::Internal, std::string(method) + " failed with an unknown exception");
    }
    return outcome;
}

} // namespace sqlstore

Result<std::unique_ptr<SqlStore>> SqlStore::open(const std::filesystem::path& database,
                                                 std::shared_ptr<FolderRoots> roots,
                                                 filebatch::StagedRegistry stagedRegistry,
                                                 std::shared_ptr<filebatch::Hooks> fileHooks,
                                                 const char* vfsName,
                                                 bool createIfMissing,
                                                 bool enableSqliteVec) {
    std::string error;
    store::Db db = store::openDb(database, false, &error, vfsName, createIfMissing, enableSqliteVec);
    if (!db) return Error{Errc::Internal, "the SQL store cannot open the database: " + error, {}};
    (void)sqlite3_busy_timeout(db.get(), 30000);
    (void)sqlite3_db_config(db.get(), SQLITE_DBCONFIG_ENABLE_LOAD_EXTENSION, 0, nullptr);
    auto control = std::make_shared<LeaseControl>();
    control->openOptions.database = database;
    if (vfsName != nullptr && *vfsName != '\0') control->openOptions.vfsName = std::string(vfsName);
    control->openOptions.createIfMissing = createIfMissing;
    control->openOptions.enableSqliteVec = enableSqliteVec;
    auto worker = std::make_unique<store::Worker>(std::move(db));
    worker->postWithDb([control](store::Db& handle) {
        std::lock_guard lock(control->mutex);
        control->db = handle.get();
    });
    return std::make_unique<SqlStore>(database, std::move(worker), std::move(control),
                                      std::move(roots), std::move(stagedRegistry), std::move(fileHooks));
}

SqlStore::SqlStore(std::filesystem::path database, std::unique_ptr<store::Worker> worker, std::shared_ptr<LeaseControl> control,
                   std::shared_ptr<FolderRoots> roots,
                   filebatch::StagedRegistry stagedRegistry,
                   std::shared_ptr<filebatch::Hooks> fileHooks)
    : m_database(std::move(database)), m_roots(std::move(roots)), m_stagedRegistry(std::move(stagedRegistry)),
      m_fileHooks(std::move(fileHooks)), m_control(std::move(control)), m_worker(std::move(worker)) {}

SqlStore::~SqlStore() { (void)shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(10)); }

void SqlStore::execStandalone(Json params, std::uint64_t maxReplyBytes, std::function<void(SqlOutcome)> done) {
    m_worker->postWithDb([control = m_control, params = std::move(params), maxReplyBytes,
                          done = std::move(done)](store::Db& db) mutable {
        SqlOutcome outcome;
        try {
            if (!db) {
                outcome.error = retiredConnectionError();
            } else {
                std::string sql;
                Json bindParams;
                if (auto err = extractSqlAndParams(params, sql, bindParams)) {
                    outcome.error = std::move(*err);
                } else {
                    savesql::Transaction tx(db.get());
                    if (!tx.open()) {
                        outcome.error = makeSqlError(db.get());
                    } else {
                        StatementResult res = executeStatement(db.get(), sql, bindParams, false);
                        if (res.error) {
                            outcome.error = std::move(*res.error);
                        } else {
                            std::string body;
                            if (res.hasColumns) {
                                body = dumpJsonSafe(res.rows);
                                if (body.size() > maxReplyBytes) {
                                    outcome.error = WireError::make(
                                        ErrorCode::TooLarge, "the SQL result is above the payload limit, so nothing was written",
                                        {{"limit", maxReplyBytes}});
                                }
                            }
                            Json header;
                            if (!outcome.error) {
                                header = {{"changes", res.changes}, {"lastInsertRowid", res.lastInsertRowid}};
                                if (res.hasColumns) header["columns"] = std::move(res.columns);
                                if (!responseHeaderFits(header)) {
                                    outcome.error = WireError::make(
                                        ErrorCode::TooLarge,
                                        "the SQL result header is above the 1 MiB frame limit, so nothing was written",
                                        {{"limit", wire::kMaxHeaderBytes}});
                                }
                            }
                            if (!outcome.error) {
                                if (!tx.commit()) {
                                    // N26: propagate original COMMIT error captured before ROLLBACK.
                                    outcome.error = makeSqlError(tx.commitError());
                                } else {
                                    outcome.result = std::move(header);
                                    outcome.payload = std::move(body);
                                }
                            }
                        }
                    }
                }
            }
            if (db && sqlite3_get_autocommit(db.get()) == 0) {
                (void)rollbackOrRecover(db, control);
            }
        } catch (const std::exception& e) {
            if (db && sqlite3_get_autocommit(db.get()) == 0) (void)rollbackOrRecover(db, control);
            outcome.error = WireError::make(ErrorCode::Internal, std::string("SQL exec failed: ") + e.what());
        } catch (...) {
            if (db && sqlite3_get_autocommit(db.get()) == 0) (void)rollbackOrRecover(db, control);
            outcome.error = WireError::make(ErrorCode::Internal, "SQL exec failed with an unknown exception");
        }
        // N6: guaranteed exactly-once settlement on all paths including exceptions.
        done(std::move(outcome));
    });
}

void SqlStore::batch(Json params, std::vector<filebatch::FileOp> files, std::string userId,
                     std::uint64_t maxReplyBytes, std::function<void(SqlOutcome)> done) {
    m_worker->postWithDb([database = m_database, roots = m_roots, stagedRegistry = m_stagedRegistry, fileHooks = m_fileHooks,
                          control = m_control, params = std::move(params), files = std::move(files), userId = std::move(userId),
                          maxReplyBytes, done = std::move(done)](store::Db& db) mutable {
        SqlOutcome outcome;
        std::optional<filebatch::PreparedBatch> preparedFiles;
        bool committed = false;
        try {
            if (!db) {
                outcome.error = retiredConnectionError();
            } else if (!params.is_object() || !params.contains("statements") || !params["statements"].is_array()) {
                outcome.error = WireError::make(ErrorCode::Validation, "sql.batch requires a statements array");
            } else {
                const Json& statements = params["statements"];
                savesql::Transaction tx(db.get());
                if (!tx.open()) {
                    outcome.error = makeSqlError(db.get());
                } else {
                    Json results = Json::array();
                    Json allRows = Json::array();
                    bool anyColumns = false;
                    for (std::size_t i = 0; i < statements.size(); ++i) {
                        std::string sql;
                        Json bindParams;
                        if (auto err = extractSqlAndParams(statements[i], sql, bindParams)) {
                            outcome.error = std::move(*err);
                            break;
                        }
                        StatementResult res = executeStatement(db.get(), sql, bindParams, false, i);
                        if (res.error) {
                            outcome.error = std::move(*res.error);
                            break;
                        }
                        Json entry = {{"changes", res.changes}, {"lastInsertRowid", res.lastInsertRowid}};
                        if (res.hasColumns) {
                            anyColumns = true;
                            entry["columns"] = std::move(res.columns);
                            allRows.push_back(std::move(res.rows));
                        } else {
                            allRows.push_back(nullptr);
                        }
                        results.push_back(std::move(entry));
                    }
                    std::string body;
                    if (!outcome.error && anyColumns) {
                        body = dumpJsonSafe(allRows);
                        if (body.size() > maxReplyBytes) {
                            outcome.error = WireError::make(
                                ErrorCode::TooLarge, "the SQL batch result is above the payload limit, so nothing was written",
                                {{"limit", maxReplyBytes}});
                        }
                    }
                    Json header;
                    if (!outcome.error) {
                        header = {{"results", std::move(results)}};
                        if (!responseHeaderFits(header)) {
                            outcome.error = WireError::make(
                                ErrorCode::TooLarge,
                                "the SQL batch result header is above the 1 MiB frame limit, so nothing was written",
                                {{"limit", wire::kMaxHeaderBytes}});
                        }
                    }
                    if (!outcome.error && !files.empty()) {
                        const FolderRoots emptyRoots;
                        const FolderRoots& activeRoots = roots ? *roots : emptyRoots;
                        const std::string privateMutId = transport::randomHex32();
                        auto prepared = filebatch::PreparedBatch::prepare(
                            db.get(), database, std::string(filebatch::kSqlFileMutationKind),
                            std::string(filebatch::kSqlPrivateDocId), privateMutId, files, activeRoots,
                            userId, stagedRegistry, fileHooks);
                        if (auto* err = std::get_if<WireError>(&prepared)) {
                            outcome.error = std::move(*err);
                        } else {
                            preparedFiles.emplace(std::get<filebatch::PreparedBatch>(std::move(prepared)));
                            if (auto applyErr = preparedFiles->apply()) {
                                preparedFiles.reset();
                                outcome.error = std::move(*applyErr);
                            } else {
                                const std::string now = store::nowIso();
                                savesql::Statement insMut(
                                    db.get(), "INSERT INTO document_mutations (id, kind, document_id, mutation_id, result_updated_at, "
                                              "schema_version, stripped_json, left_file_json, created_at) VALUES (?, ?, ?, ?, ?, 0, '{}', NULL, ?)");
                                if (!insMut.text(transport::randomHex32())
                                         .text(std::string(filebatch::kSqlFileMutationKind))
                                         .text(std::string(filebatch::kSqlPrivateDocId))
                                         .text(privateMutId)
                                         .text(now)
                                         .text(now)
                                         .done()) {
                                    outcome.error = makeSqlError(db.get());
                                    preparedFiles->rollbackApplied();
                                    preparedFiles.reset();
                                } else {
                                    preparedFiles->beforeCommit();
                                }
                            }
                        }
                    }
                    if (!outcome.error) {
                        if (!tx.commit()) {
                            // N26: capture original COMMIT error before ROLLBACK.
                            outcome.error = makeSqlError(tx.commitError());
                            if (preparedFiles) {
                                preparedFiles->rollbackApplied();
                                preparedFiles.reset();
                            }
                        } else {
                            committed = true;
                            if (preparedFiles) (void)preparedFiles->afterDurableCommit(db.get(), true);
                            outcome.result = std::move(header);
                            outcome.payload = std::move(body);
                        }
                    }
                }
            }
            if (!committed && db && sqlite3_get_autocommit(db.get()) == 0) {
                (void)rollbackOrRecover(db, control);
            }
        } catch (const std::exception& e) {
            if (!committed && preparedFiles) {
                try {
                    preparedFiles->rollbackApplied();
                } catch (...) { // NOLINT(bugprone-empty-catch): best-effort cleanup inside catch
                }
                preparedFiles.reset();
            }
            if (!committed && db && sqlite3_get_autocommit(db.get()) == 0) (void)rollbackOrRecover(db, control);
            outcome.error = WireError::make(ErrorCode::Internal, std::string("SQL batch failed: ") + e.what());
        } catch (...) {
            if (!committed && preparedFiles) {
                try {
                    preparedFiles->rollbackApplied();
                } catch (...) { // NOLINT(bugprone-empty-catch): best-effort cleanup inside catch
                }
                preparedFiles.reset();
            }
            if (!committed && db && sqlite3_get_autocommit(db.get()) == 0) (void)rollbackOrRecover(db, control);
            outcome.error = WireError::make(ErrorCode::Internal, "SQL batch failed with an unknown exception");
        }
        done(std::move(outcome));
    });
}

void SqlStore::beginTx(std::uint64_t generation, std::function<void(SqlOutcome)> done) {
    m_worker->postWithDb([control = m_control, generation, done = std::move(done)](store::Db& db) mutable {
        SqlOutcome outcome;
        bool entered = false;
        try {
            {
                std::lock_guard lock(control->mutex);
                if (control->cancelledGen.load(std::memory_order_acquire) >= generation) {
                    outcome.cancelled = true;
                } else if (!db) {
                    outcome.error = retiredConnectionError();
                    outcome.transactionClosed = true;
                } else {
                    control->activeGen = generation;
                    control->inStatement = true;
                    entered = true;
                }
            }
            if (entered) {
                const ExecutionCancelGuard cancelGuard(db.get(), control, generation);
                const bool ok = !cancelGuard.isCancelled() && savesql::exec(db.get(), "BEGIN IMMEDIATE");
                WireError beginErr;
                if (!ok && !cancelGuard.isCancelled()) beginErr = makeSqlError(db.get());
                bool cancelled = false;
                {
                    std::lock_guard lock(control->mutex);
                    control->inStatement = false;
                    cancelled = control->cancelledGen.load(std::memory_order_acquire) >= generation;
                    if (!ok) control->activeGen = 0;
                }
                if (cancelled) {
                    if (db && sqlite3_get_autocommit(db.get()) == 0) (void)rollbackOrRecover(db, control);
                    {
                        std::lock_guard lock(control->mutex);
                        if (control->activeGen == generation) control->activeGen = 0;
                    }
                    outcome.cancelled = true;
                } else if (!ok) {
                    outcome.error = std::move(beginErr);
                }
            }
        } catch (const std::exception& e) {
            if (db && sqlite3_get_autocommit(db.get()) == 0) (void)rollbackOrRecover(db, control);
            {
                std::lock_guard lock(control->mutex);
                control->inStatement = false;
                if (control->activeGen == generation) control->activeGen = 0;
            }
            outcome.error = WireError::make(ErrorCode::Internal, std::string("SQL tx begin failed: ") + e.what());
        } catch (...) {
            if (db && sqlite3_get_autocommit(db.get()) == 0) (void)rollbackOrRecover(db, control);
            {
                std::lock_guard lock(control->mutex);
                control->inStatement = false;
                if (control->activeGen == generation) control->activeGen = 0;
            }
            outcome.error = WireError::make(ErrorCode::Internal, "SQL tx begin failed with an unknown exception");
        }
        done(std::move(outcome));
    });
}

void SqlStore::queryInTx(std::uint64_t generation, Json params, std::uint64_t maxReplyBytes, std::function<void(SqlOutcome)> done) {
    m_worker->postWithDb([control = m_control, generation, params = std::move(params), maxReplyBytes,
                          done = std::move(done)](store::Db& db) mutable {
        SqlOutcome outcome;
        bool entered = false;
        try {
            // N18: decode parameters BEFORE setting inStatement, and install progress+busy handlers around execution.
            std::string sql;
            Json bindParams;
            const auto extractErr = extractSqlAndParams(params, sql, bindParams);
            {
                std::lock_guard lock(control->mutex);
                if (control->cancelledGen.load(std::memory_order_acquire) >= generation || control->activeGen != generation) {
                    outcome.cancelled = true;
                } else if (!db) {
                    outcome.error = retiredConnectionError();
                    outcome.transactionClosed = true;
                } else {
                    control->inStatement = true;
                    entered = true;
                }
            }
            if (entered) {
                StatementResult res;
                if (extractErr) {
                    res.error = *extractErr;
                } else {
                    const ExecutionCancelGuard cancelGuard(db.get(), control, generation);
                    if (!cancelGuard.isCancelled()) {
                        res = executeStatement(db.get(), sql, bindParams, true);
                    }
                }
                const bool closedBySqlite = res.error.has_value() && (sqlite3_get_autocommit(db.get()) != 0);
                bool cancelled = false;
                {
                    std::lock_guard lock(control->mutex);
                    control->inStatement = false;
                    cancelled = control->cancelledGen.load(std::memory_order_acquire) >= generation;
                    if (closedBySqlite && control->activeGen == generation) control->activeGen = 0;
                }
                if (cancelled) {
                    outcome.cancelled = true;
                } else if (res.error) {
                    if (closedBySqlite && res.error->code == ErrorCode::SqlError && res.error->data.is_object()) {
                        res.error->data["transactionClosed"] = true;
                    }
                    outcome.transactionClosed = closedBySqlite;
                    outcome.error = std::move(*res.error);
                } else {
                    std::string body = dumpJsonSafe(res.rows);
                    if (body.size() > maxReplyBytes) {
                        outcome.error = WireError::make(ErrorCode::TooLarge, "the SQL result is above the payload limit",
                                                        {{"limit", maxReplyBytes}});
                    } else {
                        Json header = {{"columns", std::move(res.columns)}};
                        if (!responseHeaderFits(header)) {
                            outcome.error = WireError::make(ErrorCode::TooLarge,
                                                            "the SQL result header is above the 1 MiB frame limit",
                                                            {{"limit", wire::kMaxHeaderBytes}});
                        } else {
                            outcome.result = std::move(header);
                            outcome.payload = std::move(body);
                        }
                    }
                }
            }
        } catch (const std::exception& e) {
            {
                std::lock_guard lock(control->mutex);
                control->inStatement = false;
            }
            outcome.error = WireError::make(ErrorCode::Internal, std::string("SQL tx query failed: ") + e.what());
        } catch (...) {
            {
                std::lock_guard lock(control->mutex);
                control->inStatement = false;
            }
            outcome.error = WireError::make(ErrorCode::Internal, "SQL tx query failed with an unknown exception");
        }
        done(std::move(outcome));
    });
}

void SqlStore::execInTx(std::uint64_t generation, Json params, std::uint64_t maxReplyBytes, std::function<void(SqlOutcome)> done) {
    m_worker->postWithDb([control = m_control, generation, params = std::move(params), maxReplyBytes,
                          done = std::move(done)](store::Db& db) mutable {
        SqlOutcome outcome;
        bool entered = false;
        bool savepointOpen = false;
        try {
            std::string sql;
            Json bindParams;
            const auto extractErr = extractSqlAndParams(params, sql, bindParams);
            {
                std::lock_guard lock(control->mutex);
                if (control->cancelledGen.load(std::memory_order_acquire) >= generation || control->activeGen != generation) {
                    outcome.cancelled = true;
                } else if (!db) {
                    outcome.error = retiredConnectionError();
                    outcome.transactionClosed = true;
                } else {
                    control->inStatement = true;
                    entered = true;
                }
            }
            if (entered) {
                StatementResult res;
                if (extractErr) {
                    res.error = *extractErr;
                } else {
                    const ExecutionCancelGuard cancelGuard(db.get(), control, generation);
                    if (!cancelGuard.isCancelled()) {
                        if (!savesql::exec(db.get(), "SAVEPOINT \"__nodetool_exec_sp\"")) {
                            res.error = makeSqlError(db.get());
                        } else {
                            savepointOpen = true;
                            res = executeStatement(db.get(), sql, bindParams, false);
                        }
                    }
                }
                const bool closedBySqlite = res.error.has_value() && (sqlite3_get_autocommit(db.get()) != 0);
                bool cancelled = false;
                {
                    std::lock_guard lock(control->mutex);
                    control->inStatement = false;
                    cancelled = control->cancelledGen.load(std::memory_order_acquire) >= generation;
                    if (closedBySqlite && control->activeGen == generation) control->activeGen = 0;
                }
                auto rollbackSavepoint = [&]() -> bool {
                    if (!savepointOpen) return true;
                    savepointOpen = false;
                    if (!db || sqlite3_get_autocommit(db.get()) != 0) return true;
                    return savesql::exec(db.get(), "ROLLBACK TO SAVEPOINT \"__nodetool_exec_sp\"") &&
                           savesql::exec(db.get(), "RELEASE SAVEPOINT \"__nodetool_exec_sp\"");
                };
                if (cancelled) {
                    (void)rollbackSavepoint();
                    outcome.cancelled = true;
                } else if (res.error) {
                    (void)rollbackSavepoint();
                    if (closedBySqlite && res.error->code == ErrorCode::SqlError && res.error->data.is_object()) {
                        res.error->data["transactionClosed"] = true;
                    }
                    outcome.transactionClosed = closedBySqlite;
                    outcome.error = std::move(*res.error);
                } else {
                    std::string body;
                    if (res.hasColumns) {
                        body = dumpJsonSafe(res.rows);
                        if (body.size() > maxReplyBytes) {
                            outcome.error = WireError::make(
                                ErrorCode::TooLarge,
                                "the SQL result is above the payload limit, so the statement was rolled back",
                                {{"limit", maxReplyBytes}});
                        }
                    }
                    Json header;
                    if (!outcome.error) {
                        header = {{"changes", res.changes}, {"lastInsertRowid", res.lastInsertRowid}};
                        if (res.hasColumns) header["columns"] = std::move(res.columns);
                        if (!responseHeaderFits(header)) {
                            outcome.error = WireError::make(
                                ErrorCode::TooLarge,
                                "the SQL result header is above the 1 MiB frame limit, so the statement was rolled back",
                                {{"limit", wire::kMaxHeaderBytes}});
                        }
                    }
                    if (outcome.error) {
                        if (!rollbackSavepoint()) {
                            if (auto rbErr = rollbackOrRecover(db, control)) {
                                outcome.error = std::move(*rbErr);
                            }
                            {
                                std::lock_guard lock(control->mutex);
                                if (control->activeGen == generation) control->activeGen = 0;
                            }
                            outcome.transactionClosed = true;
                        }
                    } else {
                        if (savepointOpen) {
                            savepointOpen = false;
                            if (db && sqlite3_get_autocommit(db.get()) == 0 &&
                                !savesql::exec(db.get(), "RELEASE SAVEPOINT \"__nodetool_exec_sp\"")) {
                                outcome.error = makeSqlError(db.get());
                                const bool closedNow = (sqlite3_get_autocommit(db.get()) != 0);
                                if (closedNow) {
                                    std::lock_guard lock(control->mutex);
                                    if (control->activeGen == generation) control->activeGen = 0;
                                }
                                outcome.transactionClosed = closedNow;
                            }
                        }
                        if (!outcome.error) {
                            outcome.result = std::move(header);
                            outcome.payload = std::move(body);
                        }
                    }
                }
            }
        } catch (const std::exception& e) {
            if (savepointOpen && db && sqlite3_get_autocommit(db.get()) == 0) {
                (void)savesql::exec(db.get(), "ROLLBACK TO SAVEPOINT \"__nodetool_exec_sp\"");
                (void)savesql::exec(db.get(), "RELEASE SAVEPOINT \"__nodetool_exec_sp\"");
            }
            {
                std::lock_guard lock(control->mutex);
                control->inStatement = false;
            }
            outcome.error = WireError::make(ErrorCode::Internal, std::string("SQL tx exec failed: ") + e.what());
        } catch (...) {
            if (savepointOpen && db && sqlite3_get_autocommit(db.get()) == 0) {
                (void)savesql::exec(db.get(), "ROLLBACK TO SAVEPOINT \"__nodetool_exec_sp\"");
                (void)savesql::exec(db.get(), "RELEASE SAVEPOINT \"__nodetool_exec_sp\"");
            }
            {
                std::lock_guard lock(control->mutex);
                control->inStatement = false;
            }
            outcome.error = WireError::make(ErrorCode::Internal, "SQL tx exec failed with an unknown exception");
        }
        done(std::move(outcome));
    });
}

void SqlStore::savepointInTx(std::uint64_t generation, std::string action, std::string name, std::function<void(SqlOutcome)> done) {
    m_worker->postWithDb([control = m_control, generation, action = std::move(action), name = std::move(name),
                          done = std::move(done)](store::Db& db) mutable {
        SqlOutcome outcome;
        bool entered = false;
        try {
            std::optional<WireError> validationErr;
            std::string stmtSql;
            if (!sqlstore::isValidSavepointName(name)) {
                validationErr = WireError::make(ErrorCode::Validation, "invalid savepoint name");
            } else if (action == "create") {
                stmtSql = "SAVEPOINT \"" + name + "\"";
            } else if (action == "release") {
                stmtSql = "RELEASE SAVEPOINT \"" + name + "\"";
            } else if (action == "rollback") {
                stmtSql = "ROLLBACK TO SAVEPOINT \"" + name + "\"";
            } else {
                validationErr = WireError::make(ErrorCode::Validation,
                                                R"(sql.tx.savepoint action must be "create", "release", or "rollback")");
            }
            {
                std::lock_guard lock(control->mutex);
                if (control->cancelledGen.load(std::memory_order_acquire) >= generation || control->activeGen != generation) {
                    outcome.cancelled = true;
                } else if (validationErr) {
                    outcome.error = std::move(*validationErr);
                } else if (!db) {
                    outcome.error = retiredConnectionError();
                    outcome.transactionClosed = true;
                } else {
                    control->inStatement = true;
                    entered = true;
                }
            }
            if (entered) {
                const ExecutionCancelGuard cancelGuard(db.get(), control, generation);
                const bool ok = !cancelGuard.isCancelled() && execSingleStatement(db.get(), stmtSql);
                WireError err;
                bool closedBySqlite = false;
                if (!ok && !cancelGuard.isCancelled()) {
                    closedBySqlite = (sqlite3_get_autocommit(db.get()) != 0);
                    err = makeSqlError(db.get(), closedBySqlite);
                }
                bool cancelled = false;
                {
                    std::lock_guard lock(control->mutex);
                    control->inStatement = false;
                    cancelled = control->cancelledGen.load(std::memory_order_acquire) >= generation;
                    if (closedBySqlite && control->activeGen == generation) control->activeGen = 0;
                }
                if (cancelled) {
                    outcome.cancelled = true;
                } else if (!ok) {
                    outcome.transactionClosed = closedBySqlite;
                    outcome.error = std::move(err);
                }
            }
        } catch (const std::exception& e) {
            {
                std::lock_guard lock(control->mutex);
                control->inStatement = false;
            }
            outcome.error = WireError::make(ErrorCode::Internal, std::string("SQL savepoint failed: ") + e.what());
        } catch (...) {
            {
                std::lock_guard lock(control->mutex);
                control->inStatement = false;
            }
            outcome.error = WireError::make(ErrorCode::Internal, "SQL savepoint failed with an unknown exception");
        }
        done(std::move(outcome));
    });
}

void SqlStore::commitTx(std::uint64_t generation, std::vector<filebatch::FileOp> files, std::string userId,
                        std::function<void(SqlOutcome)> done) {
    m_worker->postWithDb([database = m_database, roots = m_roots, stagedRegistry = m_stagedRegistry, fileHooks = m_fileHooks,
                          control = m_control, generation, files = std::move(files), userId = std::move(userId),
                          done = std::move(done)](store::Db& db) mutable {
        SqlOutcome outcome;
        std::optional<filebatch::PreparedBatch> preparedFiles;
        bool entered = false;
        bool committed = false;
        try {
            {
                std::lock_guard lock(control->mutex);
                if (control->cancelledGen.load(std::memory_order_acquire) >= generation || control->activeGen != generation) {
                    outcome.cancelled = true;
                } else if (!db) {
                    outcome.error = retiredConnectionError();
                    outcome.transactionClosed = true;
                } else {
                    control->inStatement = true;
                    entered = true;
                }
            }
            if (entered) {
                std::optional<WireError> err;
                bool cancelledBeforeCommit = false;
                if (!files.empty()) {
                    const FolderRoots emptyRoots;
                    const FolderRoots& activeRoots = roots ? *roots : emptyRoots;
                    const std::string privateMutId = transport::randomHex32();
                    auto prepared = filebatch::PreparedBatch::prepare(
                        db.get(), database, std::string(filebatch::kSqlFileMutationKind),
                        std::string(filebatch::kSqlPrivateDocId), privateMutId, files, activeRoots,
                        userId, stagedRegistry, fileHooks);
                    if (auto* prepErr = std::get_if<WireError>(&prepared)) {
                        err = std::move(*prepErr);
                    } else {
                        preparedFiles.emplace(std::get<filebatch::PreparedBatch>(std::move(prepared)));
                        if (auto applyErr = preparedFiles->apply()) {
                            preparedFiles.reset();
                            err = std::move(*applyErr);
                        } else {
                            maybeDelayBeforeSqlCommit(fileHooks);
                            // N5: check cancellation after file copying BEFORE issuing further SQLite work.
                            if (control->cancelledGen.load(std::memory_order_acquire) >= generation) {
                                cancelledBeforeCommit = true;
                            } else {
                                const ExecutionCancelGuard cancelGuard(db.get(), control, generation);
                                const std::string now = store::nowIso();
                                savesql::Statement insMut(
                                    db.get(), "INSERT INTO document_mutations (id, kind, document_id, mutation_id, result_updated_at, "
                                              "schema_version, stripped_json, left_file_json, created_at) VALUES (?, ?, ?, ?, ?, 0, '{}', NULL, ?)");
                                if (cancelGuard.isCancelled() ||
                                    !insMut.text(transport::randomHex32())
                                         .text(std::string(filebatch::kSqlFileMutationKind))
                                         .text(std::string(filebatch::kSqlPrivateDocId))
                                         .text(privateMutId)
                                         .text(now)
                                         .text(now)
                                         .done()) {
                                    if (cancelGuard.isCancelled()) {
                                        cancelledBeforeCommit = true;
                                    } else {
                                        err = makeSqlError(db.get(), true);
                                    }
                                } else {
                                    preparedFiles->beforeCommit();
                                }
                            }
                        }
                    }
                }

                // N5: synchronized commit point under control->mutex.
                // Either cancellation wins before COMMIT (rolling back files & rows),
                // or commit wins and cancelLease will not interrupt COMMIT.
                bool enterCommit = false;
                if (!err && !cancelledBeforeCommit) {
                    std::lock_guard lock(control->mutex);
                    if (control->cancelledGen.load(std::memory_order_acquire) >= generation ||
                        control->activeGen != generation) {
                        cancelledBeforeCommit = true;
                    } else {
                        control->committingGen = generation;
                        enterCommit = true;
                    }
                }

                bool ok = false;
                if (enterCommit) {
                    ok = savesql::exec(db.get(), "COMMIT");
                    if (!ok) {
                        err = makeSqlError(db.get(), true);
                    } else {
                        committed = true;
                    }
                }
                if (!ok) {
                    {
                        std::lock_guard lock(control->mutex);
                        if (control->committingGen == generation) control->committingGen = 0;
                        control->inStatement = false;
                    }
                    if (preparedFiles) {
                        preparedFiles->rollbackApplied();
                        preparedFiles.reset();
                    }
                    if (db && sqlite3_get_autocommit(db.get()) == 0) {
                        (void)rollbackOrRecover(db, control);
                    }
                }
                {
                    std::lock_guard lock(control->mutex);
                    if (control->committingGen == generation) control->committingGen = 0;
                    control->inStatement = false;
                    if (control->activeGen == generation) control->activeGen = 0;
                }
                if (ok) {
                    if (preparedFiles) (void)preparedFiles->afterDurableCommit(db.get(), true);
                    outcome.committed = true;
                } else if (cancelledBeforeCommit) {
                    outcome.cancelled = true;
                } else {
                    outcome.transactionClosed = true;
                    outcome.error = err ? std::move(*err)
                                        : WireError::make(ErrorCode::Internal, "SQL transaction commit failed");
                }
            }
        } catch (const std::exception& e) {
            {
                std::lock_guard lock(control->mutex);
                if (control->committingGen == generation) control->committingGen = 0;
                control->inStatement = false;
            }
            if (!committed && preparedFiles) {
                try {
                    preparedFiles->rollbackApplied();
                } catch (...) { // NOLINT(bugprone-empty-catch): best-effort cleanup inside catch
                }
                preparedFiles.reset();
            }
            if (!committed && db && sqlite3_get_autocommit(db.get()) == 0) (void)rollbackOrRecover(db, control);
            {
                std::lock_guard lock(control->mutex);
                if (control->activeGen == generation) control->activeGen = 0;
            }
            outcome.transactionClosed = true;
            outcome.error = WireError::make(ErrorCode::Internal, std::string("SQL tx commit failed: ") + e.what());
        } catch (...) {
            {
                std::lock_guard lock(control->mutex);
                if (control->committingGen == generation) control->committingGen = 0;
                control->inStatement = false;
            }
            if (!committed && preparedFiles) {
                try {
                    preparedFiles->rollbackApplied();
                } catch (...) { // NOLINT(bugprone-empty-catch): best-effort cleanup inside catch
                }
                preparedFiles.reset();
            }
            if (!committed && db && sqlite3_get_autocommit(db.get()) == 0) (void)rollbackOrRecover(db, control);
            {
                std::lock_guard lock(control->mutex);
                if (control->activeGen == generation) control->activeGen = 0;
            }
            outcome.transactionClosed = true;
            outcome.error = WireError::make(ErrorCode::Internal, "SQL tx commit failed with an unknown exception");
        }
        done(std::move(outcome));
    });
}

void SqlStore::rollbackTx(std::uint64_t generation, std::function<void(SqlOutcome)> done) {
    m_worker->postWithDb([control = m_control, fileHooks = m_fileHooks, generation,
                          done = std::move(done)](store::Db& db) mutable {
        SqlOutcome outcome;
        bool entered = false;
        try {
            {
                std::lock_guard lock(control->mutex);
                if (control->cancelledGen.load(std::memory_order_acquire) >= generation || control->activeGen != generation) {
                    outcome.cancelled = true;
                } else {
                    entered = true;
                }
            }
            if (entered) {
                if (auto rbErr = rollbackOrRecover(db, control, fileHooks)) {
                    outcome.error = std::move(*rbErr);
                    outcome.transactionClosed = true;
                }
                {
                    std::lock_guard lock(control->mutex);
                    if (control->activeGen == generation) control->activeGen = 0;
                }
            }
        } catch (const std::exception& e) {
            if (db && sqlite3_get_autocommit(db.get()) == 0) (void)rollbackOrRecover(db, control);
            {
                std::lock_guard lock(control->mutex);
                if (control->activeGen == generation) control->activeGen = 0;
            }
            outcome.transactionClosed = true;
            outcome.error = WireError::make(ErrorCode::Internal, std::string("SQL tx rollback failed: ") + e.what());
        } catch (...) {
            if (db && sqlite3_get_autocommit(db.get()) == 0) (void)rollbackOrRecover(db, control);
            {
                std::lock_guard lock(control->mutex);
                if (control->activeGen == generation) control->activeGen = 0;
            }
            outcome.transactionClosed = true;
            outcome.error = WireError::make(ErrorCode::Internal, "SQL tx rollback failed with an unknown exception");
        }
        done(std::move(outcome));
    });
}

void SqlStore::mutationsStandalone(std::string method, Json params, std::function<void(SqlOutcome)> done) {
    m_worker->postWithDb([database = m_database, control = m_control, method = std::move(method), params = std::move(params),
                          done = std::move(done)](store::Db& db) mutable {
        SqlOutcome outcome;
        try {
            if (!db) {
                outcome.error = retiredConnectionError();
            } else {
                savesql::Transaction tx(db.get());
                if (!tx.open()) {
                    outcome.error = makeSqlError(db.get());
                } else {
                    outcome = sqlstore::runMutationsWrite(db.get(), database, method, params);
                    if (!outcome.error) {
                        if (!tx.commit()) {
                            outcome.error = makeSqlError(tx.commitError());
                            outcome.result = Json::object();
                        }
                    }
                }
            }
            if (db && sqlite3_get_autocommit(db.get()) == 0) {
                (void)rollbackOrRecover(db, control);
            }
        } catch (const std::exception& e) {
            if (db && sqlite3_get_autocommit(db.get()) == 0) (void)rollbackOrRecover(db, control);
            outcome.error = WireError::make(ErrorCode::Internal, method + " failed: " + e.what());
        } catch (...) {
            if (db && sqlite3_get_autocommit(db.get()) == 0) (void)rollbackOrRecover(db, control);
            outcome.error = WireError::make(ErrorCode::Internal, method + " failed with an unknown exception");
        }
        done(std::move(outcome));
    });
}

void SqlStore::mutationsInTx(std::uint64_t generation, std::string method, Json params,
                             std::function<void(SqlOutcome)> done) {
    m_worker->postWithDb([database = m_database, control = m_control, generation, method = std::move(method),
                          params = std::move(params), done = std::move(done)](store::Db& db) mutable {
        SqlOutcome outcome;
        bool entered = false;
        try {
            {
                std::lock_guard lock(control->mutex);
                if (control->cancelledGen.load(std::memory_order_acquire) >= generation || control->activeGen != generation) {
                    outcome.cancelled = true;
                } else if (!db) {
                    outcome.error = retiredConnectionError();
                    outcome.transactionClosed = true;
                } else {
                    control->inStatement = true;
                    entered = true;
                }
            }
            if (entered) {
                SqlOutcome step;
                {
                    const ExecutionCancelGuard cancelGuard(db.get(), control, generation);
                    if (!cancelGuard.isCancelled()) {
                        step = (method == "mutations.find")
                                   ? sqlstore::runMutationsFind(db.get(), params)
                                   : sqlstore::runMutationsWrite(db.get(), database, method, params);
                    }
                }
                const bool closedBySqlite = step.error.has_value() && (sqlite3_get_autocommit(db.get()) != 0);
                bool cancelled = false;
                {
                    std::lock_guard lock(control->mutex);
                    control->inStatement = false;
                    cancelled = control->cancelledGen.load(std::memory_order_acquire) >= generation;
                    if (closedBySqlite && control->activeGen == generation) control->activeGen = 0;
                }
                if (cancelled) {
                    outcome.cancelled = true;
                } else if (step.error) {
                    if (closedBySqlite && step.error->code == ErrorCode::SqlError && step.error->data.is_object()) {
                        step.error->data["transactionClosed"] = true;
                    }
                    outcome.transactionClosed = closedBySqlite;
                    outcome.error = std::move(*step.error);
                } else {
                    outcome.result = std::move(step.result);
                }
            }
        } catch (const std::exception& e) {
            {
                std::lock_guard lock(control->mutex);
                control->inStatement = false;
            }
            outcome.error = WireError::make(ErrorCode::Internal, method + " in tx failed: " + e.what());
        } catch (...) {
            {
                std::lock_guard lock(control->mutex);
                control->inStatement = false;
            }
            outcome.error = WireError::make(ErrorCode::Internal, method + " in tx failed with an unknown exception");
        }
        done(std::move(outcome));
    });
}

void SqlStore::cancelLease(std::uint64_t generation, std::function<void()> onCleanedUp) {
    {
        std::lock_guard lock(m_control->mutex);
        const std::uint64_t prev = m_control->cancelledGen.load(std::memory_order_relaxed);
        if (generation > prev) m_control->cancelledGen.store(generation, std::memory_order_release);
        // N5: do not interrupt a COMMIT that already crossed the synchronized commit point.
        if (m_control->db != nullptr && m_control->activeGen == generation && m_control->inStatement &&
            m_control->committingGen != generation) {
            sqlite3_interrupt(m_control->db);
        }
    }
    m_worker->postWithDb([control = m_control, fileHooks = m_fileHooks, generation,
                          onCleanedUp = std::move(onCleanedUp)](store::Db& db) mutable {
        try {
            bool shouldRollback = false;
            {
                std::lock_guard lock(control->mutex);
                shouldRollback = (control->activeGen == generation);
            }
            if (shouldRollback && db && sqlite3_get_autocommit(db.get()) == 0) {
                (void)rollbackOrRecover(db, control, fileHooks);
            }
            {
                std::lock_guard lock(control->mutex);
                if (control->activeGen == generation) control->activeGen = 0;
            }
        } catch (...) {
            if (db && sqlite3_get_autocommit(db.get()) == 0) (void)rollbackOrRecover(db, control);
            std::lock_guard lock(control->mutex);
            if (control->activeGen == generation) control->activeGen = 0;
        }
        if (onCleanedUp) onCleanedUp();
    });
}

ShutdownStatus SqlStore::shutdown(std::chrono::steady_clock::time_point deadline) {
    if (!m_worker) return ShutdownStatus::Complete;
    {
        std::lock_guard lock(m_control->mutex);
        m_control->cancelledGen.store(std::numeric_limits<std::uint64_t>::max(), std::memory_order_release);
        if (m_control->db != nullptr && m_control->inStatement && m_control->committingGen == 0) {
            sqlite3_interrupt(m_control->db);
        }
    }
    m_worker->postWithDb([control = m_control](store::Db& db) {
        if (db && sqlite3_get_autocommit(db.get()) == 0) (void)savesql::exec(db.get(), "ROLLBACK");
        std::lock_guard lock(control->mutex);
        control->db = nullptr;
        control->activeGen = 0;
        control->committingGen = 0;
        control->inStatement = false;
    });
    return m_worker->shutdown(deadline);
}

} // namespace nodetool::daemon::server
