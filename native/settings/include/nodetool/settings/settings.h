// Setting rows and saved tool rules, through the settings module. "Always
// allow" is one tool rule, stored in a Setting row, so it lasts across
// restarts and the web Settings page reads the same row.
#pragma once

#include "nodetool/core/result.h"

#include <cstdint>
#include <functional>
#include <map>
#include <memory>
#include <string>
#include <vector>

namespace nodetool {

enum class ToolRule : std::uint8_t { Ask, AlwaysAllow };

// Thread-safe. Operations run on the backend's lane, never on the calling thread.
class Settings {
public:
    virtual ~Settings() = default;
    // The settings.list output as JSON: every catalog setting with its value.
    virtual Op<Bytes> list() = 0;
    // Writes setting rows. Unauthorized for a key the host configures.
    virtual Op<void> update(std::map<std::string, std::string> values) = 0;
    // The tool names set to "Always allow", sorted.
    virtual Op<std::vector<std::string>> alwaysAllowed() = 0;
    // Sets one rule and answers the always-allow names after the write.
    virtual Op<std::vector<std::string>> setToolRule(std::string name, ToolRule rule) = 0;
};

// One call of the settings procedures on a module instance.
using ModuleCall = std::function<Op<Bytes>(std::string procedure, std::string input, Priority priority)>;

// One tRPC call of the server backend: `input` and the result are JSON.
using SettingsCall = std::function<Op<std::string>(std::string procedure, std::string input, bool mutation)>;

namespace settings {

// The local backend: the settings procedures of a module instance.
std::unique_ptr<Settings> module(ModuleCall call);

// The server backend over settings.list, settings.update and settings.toolPermissions.
std::unique_ptr<Settings> server(SettingsCall call);

// Ownership-aware facade over a local module backend and a server backend.
// `isServerMode()` returns true when the local server owns the folder and false
// when the local SQLite write instance owns it. Operations that race with a live
// Local <-> Server handoff retry transparently on the newly active backend.
std::unique_ptr<Settings> switching(std::unique_ptr<Settings> local,
                                    std::unique_ptr<Settings> server,
                                    std::function<bool()> isServerMode);

// Rows in memory, for tests and the fake. Instances that share `store` see
// one set of rows, as two runs of an app see one database.
class MemoryStore;
std::shared_ptr<MemoryStore> memoryStore();
std::unique_ptr<Settings> memory(std::shared_ptr<MemoryStore> store);

} // namespace settings

} // namespace nodetool
