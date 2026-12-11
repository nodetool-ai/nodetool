#pragma once

#include <filesystem>
#include <span>
#include <string>
#include <string_view>
#include <vector>

// The schema check of daemon.md section 8 (D10). The daemon runs it under the
// writer.lock it holds. Free functions, no state.
namespace nodetool::daemon::server {

enum class SchemaState : std::uint8_t {
    Equal,       // the applied versions are exactly the expected list: open
    Behind,      // no database, no tracking table, or known versions with some missing: migrate
    TooNew,      // an applied version this daemon does not know: schema_too_new
    Unreadable,  // the file is not a database this daemon can read
};

struct SchemaReport {
    SchemaState state = SchemaState::Unreadable;
    std::string newestApplied;  // of the database, empty when none
    std::string newestKnown;    // of the expected list
    std::vector<std::string> unknown;  // applied versions outside the list, newer than its newest
    // Applied versions outside the list and older than its newest: renumbered or
    // retired migrations, which the TypeScript runner ignores too.
    std::vector<std::string> retired;
    std::vector<std::string> missing;  // expected versions the database lacks
    std::string message;
};

// Reads every version of _nodetool_migrations, read-only, and compares the set
// with `expected` (from DescriptorRegistry). An unknown version newer than the
// newest expected one is TooNew. An unknown older one is retired history and
// does not count, as in the TypeScript runner, which runs only the versions it
// lacks.
SchemaReport checkSchema(const std::filesystem::path& database, std::span<const std::string_view> expected);
// Overload accepting the runtime migration list from DescriptorRegistry (T1).
SchemaReport checkSchema(const std::filesystem::path& database, const std::vector<std::string>& expected);

} // namespace nodetool::daemon::server
