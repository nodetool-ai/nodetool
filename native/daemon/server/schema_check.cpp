#include "schema_check.h"

#include "nodetool/daemon/wire/paths.h"

#include <sqlite3.h>

#include <algorithm>
#include <memory>
#include <set>
#include <system_error>

namespace nodetool::daemon::server {
namespace {

// RAII for the C handles (rule 6).
struct CloseDb {
    void operator()(sqlite3* db) const noexcept { (void)sqlite3_close(db); }
};
struct FinalizeStatement {
    void operator()(sqlite3_stmt* statement) const noexcept { (void)sqlite3_finalize(statement); }
};
using Db = std::unique_ptr<sqlite3, CloseDb>;
using Statement = std::unique_ptr<sqlite3_stmt, FinalizeStatement>;

Statement prepare(sqlite3* db, const char* sql) {
    sqlite3_stmt* raw = nullptr;
    if (sqlite3_prepare_v2(db, sql, -1, &raw, nullptr) != SQLITE_OK) return nullptr;
    return Statement(raw);
}

} // namespace

SchemaReport checkSchema(const std::filesystem::path& database, std::span<const std::string_view> expected) {
    SchemaReport report;
    if (!expected.empty()) report.newestKnown = std::string(*std::max_element(expected.begin(), expected.end()));
    std::error_code ec;
    if (!std::filesystem::exists(database, ec)) {
        report.state = SchemaState::Behind;
        report.missing.assign(expected.begin(), expected.end());
        report.message = "the database does not exist yet";
        return report;
    }
    sqlite3* raw = nullptr;
    const int opened = sqlite3_open_v2(wire::pathUtf8(database).c_str(), &raw, SQLITE_OPEN_READONLY, nullptr);
    const Db db(raw);
    if (opened != SQLITE_OK) {
        report.message = std::string("cannot open the database: ") + (raw != nullptr ? sqlite3_errmsg(raw) : "out of memory");
        return report;
    }
    (void)sqlite3_busy_timeout(db.get(), 5000);
    const Statement table = prepare(db.get(), "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = '_nodetool_migrations'");
    if (!table) {
        report.message = std::string("cannot read the schema: ") + sqlite3_errmsg(db.get());
        return report;
    }
    const int hasTable = sqlite3_step(table.get());
    if (hasTable != SQLITE_ROW && hasTable != SQLITE_DONE) {
        report.message = std::string("cannot read the schema: ") + sqlite3_errmsg(db.get());
        return report;
    }
    std::set<std::string> applied;
    if (hasTable == SQLITE_ROW) {
        const Statement versions = prepare(db.get(), "SELECT version FROM _nodetool_migrations");
        if (!versions) {
            report.message = std::string("cannot read _nodetool_migrations: ") + sqlite3_errmsg(db.get());
            return report;
        }
        int step = SQLITE_DONE;
        while ((step = sqlite3_step(versions.get())) == SQLITE_ROW) {
            // NOLINTNEXTLINE(cppcoreguidelines-pro-type-reinterpret-cast): SQLite text is UTF-8 bytes
            const auto* text = reinterpret_cast<const char*>(sqlite3_column_text(versions.get(), 0));
            if (text != nullptr) applied.emplace(text);
        }
        if (step != SQLITE_DONE) {
            report.message = std::string("cannot read _nodetool_migrations: ") + sqlite3_errmsg(db.get());
            return report;
        }
    }
    if (!applied.empty()) report.newestApplied = *applied.rbegin();
    const std::set<std::string_view> known(expected.begin(), expected.end());
    for (const auto& version : applied) {
        if (known.contains(version)) continue;
        (version > report.newestKnown ? report.unknown : report.retired).push_back(version);
    }
    for (const auto version : expected) {
        if (!applied.contains(std::string(version))) report.missing.emplace_back(version);
    }
    if (!report.unknown.empty()) {
        report.state = SchemaState::TooNew;
        std::string versions;
        for (const auto& version : report.unknown) versions += (versions.empty() ? "" : ", ") + version;
        report.message = "the database has migration " + versions + ", newer than this daemon knows (" + report.newestKnown + ")";
    } else if (!report.missing.empty()) {
        report.state = SchemaState::Behind;
        report.message = "the database lacks migration " + report.missing.front();
    } else {
        report.state = SchemaState::Equal;
    }
    return report;
}

SchemaReport checkSchema(const std::filesystem::path& database, const std::vector<std::string>& expected) {
    std::vector<std::string_view> views;
    views.reserve(expected.size());
    for (const auto& version : expected) views.emplace_back(version);
    return checkSchema(database, std::span<const std::string_view>(views));
}

} // namespace nodetool::daemon::server
