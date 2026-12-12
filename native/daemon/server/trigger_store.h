#pragma once

#include "trigger_cron.h"

#include <sqlite3.h>

#include <cstdint>
#include <optional>
#include <string>
#include <string_view>

// Legacy workflow-save trigger registration sync helper used by save_store.cpp
// and lifecycle_store.cpp until T13 retires legacy stores. All runtime trigger
// RPCs, scheduling, file watching, and job execution live in nodetool-scheduler.
namespace nodetool::daemon::server::triggers {

inline constexpr std::string_view kInvalidSchedulePrefix = "Schedule not armed: ";
inline constexpr std::string_view kCronTriggerNodeType = "nodetool.triggers.ScheduleTrigger";
inline constexpr std::string_view kEmailTriggerNodeType = "lib.mail.EmailTrigger";

// Maps a workflow node type to its trigger kind ("webhook" | "schedule" | "file_watch" | "manual").
std::optional<std::string_view> triggerKindForNodeType(std::string_view nodeType) noexcept;

// Current wall-clock UTC milliseconds.
std::int64_t nowEpochMs() noexcept;

// Reconciles `trigger_registrations` for `workflowId` against `graphJson`.
// Caller owns the transaction (runs inside commitSave / createDocument).
// Preserves `enabled` on existing rows and webhook tokens/secrets without rotating.
bool syncWorkflowTriggers(sqlite3* db, const std::string& userId, const std::string& workflowId, const std::string& graphJson,
                          std::int64_t nowMs = nowEpochMs());

} // namespace nodetool::daemon::server::triggers
