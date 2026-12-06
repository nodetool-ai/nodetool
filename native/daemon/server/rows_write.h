#pragma once

#include "nodetool/daemon/wire/messages.h"

#include <nlohmann/json.hpp>

#include <optional>
#include <string>
#include <string_view>
#include <vector>

// The row writes of rows.write.v1 (daemon.md 7.6): threads.*, messages.create,
// workflows.* and entities.*. Stateless.
namespace nodetool::daemon::server {

// One accepted row write, ready for the write scheduler.
struct RowWritePlan {
    // The write lane procedure that runs it.
    std::string procedure;
    // The scheduler key (4.9). Writes with one key run in the order they arrived.
    std::string key;
    // The write can touch a project file, so the folder roots are refreshed first (D13).
    bool refreshRoots = false;
};

// True for a method of rows.write.v1.
bool isRowWriteMethod(std::string_view method) noexcept;

// The procedure the write lane must have for `method`. Empty: not a row write.
std::string_view rowWriteProcedure(std::string_view method) noexcept;

// The plan of `method` with the row input `body`. Nullopt: not a row write.
// A message waits for the earlier writes of its thread, a workflow write for
// the earlier saves of that workflow, and an entity write for the earlier
// writes of its asset.
std::optional<RowWritePlan> planRowWrite(std::string_view method, const nlohmann::json& body);

// The change events of a committed row write (4.6). `body` is the row input
// and `output` the answer of the write lane. An entity is an image asset with
// a marker, so an entity write also changes its asset row.
std::vector<wire::ChangeEvent> rowWriteEvents(std::string_view method, const nlohmann::json& body,
                                              const nlohmann::json& output, const std::string& writerInstance,
                                              const std::string& ownerId);

} // namespace nodetool::daemon::server
