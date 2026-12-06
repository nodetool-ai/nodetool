#pragma once

#include "store_common.h"

#include "nodetool/core/lane.h"
#include "nodetool/core/result.h"
#include "nodetool/daemon/wire/errors.h"
#include "nodetool/daemon/wire/messages.h"

#include <chrono>
#include <filesystem>
#include <functional>
#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

// settings.v1 in the daemon (daemon.md 7.3): the user's setting rows of
// `nodetool_settings` and the saved tool rules. The rules are those of
// settings-module.ts of document-services with the host the QuickJS guest
// gave it: no cloud profile, no environment fallback, and no stored secret
// names, so a secret setting always lists `null` (D6). The catalog is
// settings_catalog.generated.h.
namespace nodetool::daemon::server {

// One accepted request of the four settings methods. A value.
struct SettingsRequest {
    std::string method;
    std::string userId;
    // The request payload, JSON text. The daemon sends "{}" for an empty payload.
    std::string input;
};

// What the operation ended with. A value, built on the store's thread and read on the IO thread.
struct SettingsOutcome {
    std::optional<wire::WireError> error;
    // The response payload, JSON text as JSON.stringify writes it.
    std::string payload;
    // The events of the write. The daemon stamps the writer.
    std::vector<wire::ChangeEvent> events;
};

namespace settingsstore {

// The setting row that holds the "Always allow" rule keys (TOOL_RULES_SETTING_KEY).
inline constexpr std::string_view kToolRulesKey = "tool_permissions.always_allow";

struct Context {
    // The keys that configure the host (refusedHostSettingKeys). A write that names one is refused.
    std::vector<std::string> hostKeys;
};

// Whether `method` is one of the four settings methods.
bool serves(std::string_view method) noexcept;

// Runs one operation on `db`, which must be a read-write connection. Any
// thread that owns `db`. A write is one transaction.
SettingsOutcome run(sqlite3* db, const Context& context, const SettingsRequest& request);

} // namespace settingsstore

// Thread-safe. `submit` hands the operation to the one store::Worker, which
// owns a read-write connection. All four methods run under the daemon's write
// scheduler with the key `setting` (D12), so a list is ordered between the
// writes around it and the store never writes while another backend writes.
class SettingsStore {
public:
    struct Options {
        std::filesystem::path database;
        std::vector<std::string> hostKeys;
    };
    static Result<std::unique_ptr<SettingsStore>> open(Options options);
    SettingsStore(Options options, std::unique_ptr<store::Worker> worker);
    SettingsStore(const SettingsStore&) = delete;
    SettingsStore& operator=(const SettingsStore&) = delete;

    // Runs the operation on the store's thread. `done` runs there, once.
    void submit(SettingsRequest request, std::function<void(SettingsOutcome)> done);
    // Ends the thread. Complete: it is joined and the connection is closed.
    ShutdownStatus shutdown(std::chrono::steady_clock::time_point deadline);

private:
    const Options m_options;
    // Owned here. The worker owns its thread and the connection.
    std::unique_ptr<store::Worker> m_worker;
};

} // namespace nodetool::daemon::server
