#pragma once

#include "store_common.h"

#include <sqlite3.h>

#include <string>
#include <string_view>

// Run trace reads (runs.list, runs.get, runs.trace, runs.logs) against
// nodetool_run_traces and nodetool_run_spans, matching packages/execution/src/runs.ts.
// Runs on a ReadStore worker connection inside its read transaction.
namespace nodetool::daemon::server::runtraces {

bool serves(std::string_view procedure) noexcept;

store::Json run(sqlite3* db, const std::string& userId, std::string_view procedure, const store::Json& input);

} // namespace nodetool::daemon::server::runtraces
