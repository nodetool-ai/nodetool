#include "store_common.h"

#include "nodetool/daemon/transport.h"
#include "nodetool/daemon/wire/paths.h"

#include <sqlite-vec.h>

#include <algorithm>
#include <array>
#include <chrono>
#include <cmath>
#include <condition_variable>
#include <cstdio>
#include <deque>
#include <mutex>

namespace nodetool::daemon::server::store {
namespace {

namespace fs = std::filesystem;

bool contains(std::initializer_list<std::string_view> names, std::string_view name) {
    return std::find(names.begin(), names.end(), name) != names.end();
}

// new Date(ms).toISOString().
std::string isoOf(std::int64_t ms) {
    using namespace std::chrono;
    const sys_time<milliseconds> at{milliseconds(ms)};
    const auto day = floor<days>(at);
    const year_month_day date{day};
    const hh_mm_ss<milliseconds> time{at - day};
    std::array<char, 40> text{};
    (void)std::snprintf(text.data(), text.size(), "%04d-%02u-%02uT%02d:%02d:%02d.%03dZ", static_cast<int>(date.year()),
                        static_cast<unsigned>(date.month()), static_cast<unsigned>(date.day()), static_cast<int>(time.hours().count()),
                        static_cast<int>(time.minutes().count()), static_cast<int>(time.seconds().count()),
                        static_cast<int>(time.subseconds().count()));
    return text.data();
}

constexpr std::int64_t maxIsoMs() noexcept {
    using namespace std::chrono;
    const year_month_day maxDate{year(9999), month(12), day(31)};
    // Widen sys_days to milliseconds (int64_t) first: on MSVC STL, days/hours/minutes use 32-bit int,
    // so sys_days(9999-12-31) + hours(23) + minutes(59) overflows int32_t before seconds/milliseconds widen it.
    const sys_time<milliseconds> maxAt =
        sys_time<milliseconds>{sys_days(maxDate)} + hours(23) + minutes(59) + seconds(59) + milliseconds(999);
    return maxAt.time_since_epoch().count();
}
static_assert(maxIsoMs() == 253402300799999LL);

// Parses an ISO-8601 timestamp with optional fractional seconds and 'Z' or +/-HH:MM
// offset into UTC milliseconds since epoch, or nullopt if not a valid bounded ISO timestamp
// (years 0000..9999, UTC ms <= 9999-12-31T23:59:59.999Z).
std::optional<std::int64_t> parseIsoMsImpl(std::string_view text) noexcept {
    using namespace std::chrono;
    auto parseDigits = [&](std::size_t pos, std::size_t count, int& out) noexcept -> bool {
        if (pos + count > text.size()) return false;
        int val = 0;
        for (std::size_t i = 0; i < count; ++i) {
            const char c = text[pos + i];
            if (c < '0' || c > '9') return false;
            val = val * 10 + (c - '0');
        }
        out = val;
        return true;
    };
    if (text.size() < 20) return std::nullopt;
    int y = 0, mo = 0, d = 0, h = 0, mi = 0, sec = 0;
    if (!parseDigits(0, 4, y) || text[4] != '-' ||
        !parseDigits(5, 2, mo) || text[7] != '-' ||
        !parseDigits(8, 2, d) || (text[10] != 'T' && text[10] != 't' && text[10] != ' ') ||
        !parseDigits(11, 2, h) || text[13] != ':' ||
        !parseDigits(14, 2, mi) || text[16] != ':' ||
        !parseDigits(17, 2, sec)) {
        return std::nullopt;
    }
    if (h > 23 || mi > 59 || sec > 59) return std::nullopt;
    const year_month_day date{year(y), month(static_cast<unsigned>(mo)), day(static_cast<unsigned>(d))};
    if (!date.ok()) return std::nullopt;

    std::size_t pos = 19;
    int millis = 0;
    if (pos < text.size() && text[pos] == '.') {
        ++pos;
        const std::size_t start = pos;
        int scale = 100;
        while (pos < text.size() && text[pos] >= '0' && text[pos] <= '9') {
            if (scale > 0) {
                millis += (text[pos] - '0') * scale;
                scale /= 10;
            }
            ++pos;
        }
        if (pos == start) return std::nullopt;
    }

    std::int64_t offsetMinutes = 0;
    if (pos == text.size()) {
        return std::nullopt;
    }
    if (text[pos] == 'Z' || text[pos] == 'z') {
        if (pos + 1 != text.size()) return std::nullopt;
    } else if (text[pos] == '+' || text[pos] == '-') {
        const std::int64_t sign = text[pos] == '+' ? 1 : -1;
        int offH = 0, offM = 0;
        if (pos + 6 != text.size() || !parseDigits(pos + 1, 2, offH) || text[pos + 3] != ':' || !parseDigits(pos + 4, 2, offM)) {
            return std::nullopt;
        }
        if (offH > 23 || offM > 59) return std::nullopt;
        offsetMinutes = sign * (static_cast<std::int64_t>(offH) * 60 + offM);
    } else {
        return std::nullopt;
    }

    const sys_time<milliseconds> at =
        sys_time<milliseconds>{sys_days(date)} + hours(h) + minutes(mi) + seconds(sec) + milliseconds(millis) - minutes(offsetMinutes);
    const std::int64_t ms = at.time_since_epoch().count();
    if (ms > maxIsoMs()) return std::nullopt;
    return ms;
}

// Workspace.isVirtual of the models: a path on a disk is absolute.
bool onDisk(const std::string& path) {
    if (path.starts_with('/') || path.starts_with("\\\\")) return true;
    return path.size() >= 3 && std::isalpha(static_cast<unsigned char>(path[0])) != 0 && path[1] == ':' && (path[2] == '/' || path[2] == '\\');
}

} // namespace

void requireOk(sqlite3* db, const savesql::Statement& statement, std::string_view what) {
    if (statement.failed()) throw refuse(wire::ErrorCode::Internal, std::string(what) + " failed: " + sqlite3_errmsg(db));
}

Refusal refuse(wire::ErrorCode code, std::string message, Json data) {
    return Refusal{wire::WireError::make(code, std::move(message), std::move(data))};
}

Scope Scope::of(const Json& input) {
    Scope scope;
    if (!input.is_object() || !input.contains("scope")) return scope;
    const Json projects = input["scope"].is_object() ? input["scope"].value("projects", Json()) : Json();
    if (projects.is_string() && projects.get<std::string>() == "*") return scope;
    scope.all = false;
    scope.valid = projects.is_array();
    if (scope.valid) {
        for (const auto& id : projects) {
            if (id.is_string()) scope.projects.push_back(id.get<std::string>());
            else scope.valid = false;
        }
    }
    return scope;
}

bool Scope::names(const std::string& projectId) const {
    return std::find(projects.begin(), projects.end(), projectId) != projects.end();
}

bool Scope::covers(const std::string& userId, const std::string& projectId) const {
    return all || names(answeredProject(userId, projectId));
}

Refusal invalidScope() { return refuse(wire::ErrorCode::Validation, R"(scope.projects must be "*" or an array of project ids)"); }

bool isLoose(std::string_view projectId) noexcept { return projectId.empty() || projectId == "default"; }

std::string answeredProject(const std::string& userId, const std::string& projectId) {
    return isLoose(projectId) ? "personal:" + userId : projectId;
}

std::string projectCondition(const std::string& column, const std::string& userId, const std::string& projectId,
                             std::vector<std::string>& values) {
    values.push_back(projectId);
    if (projectId != "personal:" + userId) return column + " = ?";
    return "(" + column + " = ? OR " + column + " IS NULL OR " + column + " = '' OR " + column + " = 'default')";
}

std::string stringOf(const Json& object, std::string_view key) {
    if (!object.is_object()) return {};
    const auto it = object.find(key);
    return it != object.end() && it->is_string() ? it->get<std::string>() : std::string();
}

bool isShortId(std::string_view id) noexcept {
    return id.size() == 12 && std::all_of(id.begin(), id.end(), [](char c) { return (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'); });
}

std::string nowIso() { return isoOf(transport::nowMs()); }

std::optional<std::int64_t> parseIsoMs(std::string_view text) noexcept { return parseIsoMsImpl(text); }

std::optional<std::string> tryNextIsoAfter(const std::string& previous) {
    const auto before = parseIsoMsImpl(previous);
    if (!before) return std::nullopt;
    constexpr std::int64_t kMax = maxIsoMs();
    if (*before >= kMax) return std::nullopt;

    std::int64_t target = std::max(transport::nowMs(), *before + 1);
    if (target > kMax) return std::nullopt;
    std::string candidate = isoOf(target);
    // N7: when `previous` omits fractional seconds (e.g. "2035-01-01T00:00:00Z"),
    // "2035-01-01T00:00:00.001Z" sorts lexicographically before `previous` ('.' < 'Z').
    // Bump to the next whole second so `candidate` strictly advances BOTH chronologically
    // and lexicographically, failing cleanly if that overflows 9999-12-31T23:59:59.999Z.
    if (candidate <= previous) {
        const std::int64_t nextSec = (*before >= 0) ? ((*before / 1000) + 1) * 1000 : ((*before / 1000) * 1000 + 1000);
        if (nextSec > kMax) return std::nullopt;
        target = std::max(target, nextSec);
        if (target > kMax) return std::nullopt;
        candidate = isoOf(target);
    }
    if (candidate <= previous || !parseIsoMsImpl(candidate)) return std::nullopt;
    return candidate;
}

std::string nextIsoAfter(const std::string& previous) {
    if (auto next = tryNextIsoAfter(previous)) return std::move(*next);
    std::string candidate = isoOf(transport::nowMs());
    if (candidate <= previous) return previous + ".1";
    return candidate;
}

std::optional<std::int64_t> tryNextRevision(std::int64_t current) noexcept {
    if (current < 0 || current >= std::numeric_limits<std::int64_t>::max()) return std::nullopt;
    return current + 1;
}

Db openDb(const fs::path& database, bool readOnly, std::string* error, const char* vfsName,
          bool createIfMissing, bool enableSqliteVec) {
    sqlite3* raw = nullptr;
    unsigned flags = static_cast<unsigned>(readOnly ? SQLITE_OPEN_READONLY : SQLITE_OPEN_READWRITE) |
                     static_cast<unsigned>(SQLITE_OPEN_NOMUTEX);
    if (!readOnly && createIfMissing) {
        flags |= static_cast<unsigned>(SQLITE_OPEN_CREATE);
    }
    const int rc = sqlite3_open_v2(wire::pathUtf8(database).c_str(), &raw, static_cast<int>(flags), vfsName);
    Db db(raw);
    if (rc != SQLITE_OK) {
        if (error != nullptr) *error = raw != nullptr ? sqlite3_errmsg(raw) : "out of memory";
        return nullptr;
    }
    (void)sqlite3_busy_timeout(raw, 5000);
    (void)sqlite3_db_config(raw, SQLITE_DBCONFIG_ENABLE_LOAD_EXTENSION, 0, nullptr);
    if (enableSqliteVec) {
        char* vecErr = nullptr;
        const int vecRc = sqlite3_vec_init(raw, &vecErr, nullptr);
        if (vecRc != SQLITE_OK) {
            if (error != nullptr) *error = vecErr != nullptr ? std::string(vecErr) : "sqlite3_vec_init failed";
            if (vecErr != nullptr) sqlite3_free(vecErr);
            return nullptr;
        }
        if (vecErr != nullptr) sqlite3_free(vecErr);
    }
    if (readOnly) {
        (void)savesql::exec(raw, "PRAGMA query_only = ON");
    } else {
        (void)savesql::exec(raw, "PRAGMA journal_mode = WAL");
#if defined(NODETOOL_DAEMON_TEST_HOOKS)
        // NOLINTNEXTLINE(concurrency-mt-unsafe): test-only env hook set before daemon startup
        const char* syncMode = std::getenv("NODETOOL_DAEMON_TEST_SYNC_MODE");
        if (syncMode != nullptr && std::string_view(syncMode) == "off") {
            (void)savesql::exec(raw, "PRAGMA synchronous = OFF");
            return db;
        }
#endif
        (void)savesql::exec(raw, "PRAGMA synchronous = FULL");
#if defined(__APPLE__)
        (void)savesql::exec(raw, "PRAGMA fullfsync = ON");
#endif
    }
    return db;
}

Json cellJson(const savesql::Cell& cell) {
    if (const auto* text = std::get_if<std::string>(&cell)) return *text;
    if (const auto* number = std::get_if<std::int64_t>(&cell)) return *number;
    if (const auto* real = std::get_if<double>(&cell)) {
        // A whole number prints as JSON.stringify prints it.
        if (std::isfinite(*real) && std::floor(*real) == *real && std::fabs(*real) < 9.0e15) return static_cast<std::int64_t>(*real);
        return *real;
    }
    return nullptr;
}

Json rowJson(const Row& row, std::initializer_list<std::string_view> json, std::initializer_list<std::string_view> boolean) {
    Json out = Json::object();
    for (const auto& [name, cell] : row) {
        if (contains(json, name)) {
            const auto* text = std::get_if<std::string>(&cell);
            Json parsed = text != nullptr ? Json::parse(*text, nullptr, false) : Json(nullptr);
            if (parsed.is_discarded()) parsed = nullptr;
            out[name] = std::move(parsed);
        } else if (contains(boolean, name)) {
            if (std::holds_alternative<std::nullptr_t>(cell)) out[name] = nullptr;
            else out[name] = savesql::integerOf(row, name) != 0;
        } else {
            out[name] = cellJson(cell);
        }
    }
    return out;
}

Found findOwned(sqlite3* db, const std::string& table, const std::string& userId, const std::string& id) {
    {
        Statement exact(db, "SELECT * FROM " + table + " WHERE id = ? AND user_id = ? LIMIT 1");
        if (exact.text(id).text(userId).row()) return {exact.all(), std::nullopt};
        requireOk(db, exact, "the read of " + table);
    }
    if (!isShortId(id)) return {};
    Statement prefix(db, "SELECT * FROM " + table + " WHERE user_id = ? AND substr(id, 1, 12) = ? LIMIT 2");
    if (!prefix.text(userId).text(id).row()) {
        requireOk(db, prefix, "the read of " + table);
        return {};
    }
    Row first = prefix.all();
    if (prefix.row()) {
        return {std::nullopt, refuse(wire::ErrorCode::Validation, "short id \"" + id + "\" matches more than one row; use the full id")};
    }
    return {std::move(first), std::nullopt};
}

Found findOwnedScoped(sqlite3* db, const std::string& table, const std::string& userId, const std::string& id,
                      const Scope& scope) {
    if (!scope.valid) return {std::nullopt, invalidScope()};
    {
        Statement exact(db, "SELECT * FROM " + table + " WHERE id = ? AND user_id = ? LIMIT 1");
        if (exact.text(id).text(userId).row()) return {exact.all(), std::nullopt};
        requireOk(db, exact, "the read of " + table);
    }
    if (!isShortId(id)) return {};
    if (scope.all) return findOwned(db, table, userId, id);
    if (scope.projects.empty()) return {};

    std::string projSql;
    std::vector<std::string> projVals;
    for (const std::string& pid : scope.projects) {
        if (!projSql.empty()) projSql += " OR ";
        projSql += projectCondition("project_id", userId, pid, projVals);
    }
    Statement prefix(db, "SELECT * FROM " + table + " WHERE user_id = ? AND substr(id, 1, 12) = ? AND (" + projSql + ") LIMIT 2");
    prefix.text(userId).text(id);
    for (const std::string& v : projVals) prefix.text(v);
    if (!prefix.row()) {
        requireOk(db, prefix, "the scoped read of " + table);
        return {};
    }
    Row first = prefix.all();
    if (prefix.row()) {
        return {std::nullopt, refuse(wire::ErrorCode::Validation, "short id \"" + id + "\" matches more than one row; use the full id")};
    }
    return {std::move(first), std::nullopt};
}

std::string_view documentTable(std::string_view kind) noexcept {
    static constexpr std::array<std::pair<std::string_view, std::string_view>, 8> kTables{{
        {"workflow", "nodetool_workflows"}, {"script", "scripts"}, {"storyboard", "storyboards"},
        {"image_document", "image_documents"}, {"sketch", "image_documents"}, {"timeline", "timeline_sequences"},
        {"jsscript", "js_scripts"}, {"application", "applications"}}};
    for (const auto& [name, table] : kTables) if (name == kind) return table;
    return {};
}

std::optional<ProjectFolder> folderOf(sqlite3* db, const std::string& userId, const std::string& projectId) {
    const bool personal = isLoose(projectId) || projectId == "personal:" + userId;
    Statement query(db, std::string("SELECT p.id, w.path FROM projects p JOIN nodetool_workspaces w ON w.id = p.workspace_id AND w.user_id = p.user_id "
                                    "WHERE p.user_id = ? AND p.deleted_at IS NULL AND ") +
                            (personal ? "p.kind = 'personal' ORDER BY p.created_at LIMIT 1" : "p.id = ?"));
    query.text(userId);
    if (!personal) query.text(projectId);
    if (!query.row()) return std::nullopt;
    const Row row = query.all();
    const std::string path = savesql::textOf(row, "path");
    if (!onDisk(path)) return std::nullopt;
    std::error_code ec;
    fs::path folder = fs::canonical(wire::pathFromUtf8(path), ec);
    if (ec || !fs::is_directory(folder, ec)) return std::nullopt;
    return ProjectFolder{savesql::textOf(row, "id"), std::move(folder)};
}

std::vector<std::string> workspaceFolders(sqlite3* db, const std::string& userId) {
    std::vector<std::string> out;
    Statement query(db, "SELECT path FROM nodetool_workspaces WHERE user_id = ?");
    query.text(userId);
    while (query.row()) {
        const std::string path = savesql::textOf(query.all(), "path");
        if (onDisk(path) && std::find(out.begin(), out.end(), path) == out.end()) out.push_back(path);
    }
    requireOk(db, query, "the read of the workspace folders");
    return out;
}

bool insideFolder(const fs::path& folder, const fs::path& path) {
    if (folder.empty() || path.empty()) return false;
    std::error_code ec;
    const fs::path root = fs::canonical(folder, ec);
    if (ec || !fs::is_directory(root, ec) || ec) return false;

    // Strip trailing slashes (empty filename components) while keeping root_path intact.
    fs::path target = path;
    while (!target.has_filename() && target != target.root_path()) {
        const fs::path parent = target.parent_path();
        if (parent == target) break;
        target = parent;
    }
    if (target.empty() || target.filename() == "..") return false;

    // Resolve symlinks component-by-component (including dangling leaf and intermediate links)
    // with a bounded hop count to reject symlink loops, then normalize any remaining segments.
    constexpr int kMaxSymlinkHops = 40;
    int hops = 0;
    fs::path current;
    if (target.is_absolute()) {
        current = std::move(target);
    } else {
        const fs::path cwd = fs::current_path(ec);
        if (ec) return false;
        current = cwd / target;
    }

    fs::path resolved;
    while (true) {
        fs::path built;
        bool expanded = false;
        const auto end = current.end();
        for (auto it = current.begin(); it != end; ++it) {
            const fs::path& part = *it;
            if (part.empty() || part == ".") continue;
            if (part == "..") {
                if (built.has_relative_path()) built = built.parent_path();
                continue;
            }
            built /= part;
            std::error_code stEc;
            const fs::file_status st = fs::symlink_status(built, stEc);
            if (!stEc && fs::is_symlink(st)) {
                if (++hops > kMaxSymlinkHops) return false;
                fs::path linkTarget = fs::read_symlink(built, stEc);
                if (stEc || linkTarget.empty()) return false;
                fs::path next = linkTarget.is_absolute() ? std::move(linkTarget) : (built.parent_path() / linkTarget);
                auto rem = it;
                for (++rem; rem != end; ++rem) next /= *rem;
                current = std::move(next);
                expanded = true;
                break;
            }
        }
        if (!expanded) {
            resolved = fs::weakly_canonical(built, ec);
            if (ec || resolved.empty()) return false;
            break;
        }
    }

    const fs::path relative = resolved.lexically_relative(root);
    if (relative.empty()) return false;
    for (const fs::path& part : relative) {
        if (part == "..") return false;
    }
    return true;
}

struct Worker::State {
    std::mutex mutex;
    std::condition_variable wake;
    std::deque<DbJob> jobs; // guarded by mutex
    bool stopping = false;  // guarded by mutex
    bool ended = false;     // guarded by mutex: the thread has returned
    std::condition_variable endedSignal;
    // The thread only, after the constructor handed it over.
    Db db;
};

Worker::Worker(Db db) : m_state(std::make_shared<State>()) {
    m_state->db = std::move(db);
    // The closure holds the shared state, never this object (rule 12).
    m_thread = std::jthread([state = m_state] {
        while (true) {
            DbJob job;
            {
                std::unique_lock lock(state->mutex);
                state->wake.wait(lock, [&] { return state->stopping || !state->jobs.empty(); });
                if (state->jobs.empty()) break;
                job = std::move(state->jobs.front());
                state->jobs.pop_front();
            }
            // A job answers its caller itself. An exception that leaves one must not end the process.
            try {
                job(state->db);
            } catch (...) {  // NOLINT(bugprone-empty-catch): the job has no reply channel here, and the next job must run
            }
        }
        // Every SQLite handle is closed before the daemon releases writer.lock.
        state->db.reset();
        {
            std::lock_guard lock(state->mutex);
            state->ended = true;
        }
        state->endedSignal.notify_all();
    });
}

Worker::~Worker() { (void)shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(10)); }

void Worker::post(Job job) {
    postWithDb([job = std::move(job)](Db& db) mutable { job(db.get()); });
}

void Worker::postWithDb(DbJob job) {
    {
        std::lock_guard lock(m_state->mutex);
        if (m_state->stopping) return;
        m_state->jobs.push_back(std::move(job));
    }
    m_state->wake.notify_one();
}

ShutdownStatus Worker::shutdown(std::chrono::steady_clock::time_point deadline) {
    std::unique_lock lock(m_state->mutex);
    m_state->stopping = true;
    m_state->wake.notify_all();
    if (!m_state->endedSignal.wait_until(lock, deadline, [&] { return m_state->ended; })) return ShutdownStatus::TimedOut;
    lock.unlock();
    if (m_thread.joinable()) m_thread.join();
    return ShutdownStatus::Complete;
}

} // namespace nodetool::daemon::server::store
