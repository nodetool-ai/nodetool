#include "store_common.h"

#include "nodetool/daemon/transport.h"
#include "nodetool/daemon/wire/paths.h"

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

// Milliseconds of an ISO time of the shape isoOf writes, or -1.
std::int64_t msOfIso(const std::string& text) {
    using namespace std::chrono;
    int y = 0;
    unsigned mo = 0;
    unsigned d = 0;
    int h = 0;
    int mi = 0;
    int sec = 0;
    int millis = 0;
    // NOLINTNEXTLINE(cert-err34-c,bugprone-unchecked-string-to-number-conversion): the count of converted fields is checked
    if (std::sscanf(text.c_str(), "%4d-%2u-%2uT%2d:%2d:%2d.%3dZ", &y, &mo, &d, &h, &mi, &sec, &millis) != 7) return -1;
    const year_month_day date{year(y), month(mo), day(d)};
    if (!date.ok()) return -1;
    const sys_time<milliseconds> at = sys_days(date) + hours(h) + minutes(mi) + seconds(sec) + milliseconds(millis);
    return at.time_since_epoch().count();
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

std::string nextIsoAfter(const std::string& previous) {
    const std::int64_t now = transport::nowMs();
    const std::int64_t before = msOfIso(previous);
    return isoOf(before >= 0 && now <= before ? before + 1 : now);
}

Db openDb(const fs::path& database, bool readOnly, std::string* error) {
    sqlite3* raw = nullptr;
    const unsigned flags = static_cast<unsigned>(readOnly ? SQLITE_OPEN_READONLY : SQLITE_OPEN_READWRITE) | static_cast<unsigned>(SQLITE_OPEN_NOMUTEX);
    const int rc = sqlite3_open_v2(wire::pathUtf8(database).c_str(), &raw, static_cast<int>(flags), nullptr);
    Db db(raw);
    if (rc != SQLITE_OK) {
        if (error != nullptr) *error = raw != nullptr ? sqlite3_errmsg(raw) : "out of memory";
        return nullptr;
    }
    (void)sqlite3_busy_timeout(raw, 5000);
    if (readOnly) (void)savesql::exec(raw, "PRAGMA query_only = ON");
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
    std::error_code ec;
    const fs::path root = fs::canonical(folder, ec);
    if (ec) return false;
    const fs::path parent = fs::canonical(path.parent_path(), ec);
    if (ec) return false;
    const fs::path relative = parent.lexically_relative(root);
    return !relative.empty() && *relative.begin() != "..";
}

struct Worker::State {
    std::mutex mutex;
    std::condition_variable wake;
    std::deque<Job> jobs;   // guarded by mutex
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
            Job job;
            {
                std::unique_lock lock(state->mutex);
                state->wake.wait(lock, [&] { return state->stopping || !state->jobs.empty(); });
                if (state->jobs.empty()) break;
                job = std::move(state->jobs.front());
                state->jobs.pop_front();
            }
            // A job answers its caller itself. An exception that leaves one must not end the process.
            try {
                job(state->db.get());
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
