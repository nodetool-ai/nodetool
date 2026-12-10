#pragma once

#include "trigger_cron.h"

#include <nlohmann/json.hpp>
#include <sqlite3.h>

#include <cstdint>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

// SQLite persistence and domain rules for daemon-managed triggers
// (`trigger_registrations`, `trigger_inputs`, `nodetool_jobs`, `run_events`).
// Every function runs synchronously on the caller's SQLite connection (never shared).
namespace nodetool::daemon::server::triggers {

inline constexpr int kMaxConsecutiveFailures = 5;
inline constexpr std::string_view kInvalidSchedulePrefix = "Schedule not armed: ";
inline constexpr std::string_view kCronTriggerNodeType = "nodetool.triggers.ScheduleTrigger";
inline constexpr std::string_view kEmailTriggerNodeType = "lib.mail.EmailTrigger";

struct TriggerRegistrationRow {
    std::string id;
    std::string userId;
    std::string workflowId;
    std::string nodeId;
    std::string kind;
    nlohmann::json configJson = nlohmann::json::object();
    bool enabled = false;
    std::optional<std::string> cursor;
    std::optional<std::string> lastFiredAt;
    std::optional<std::string> lastError;
    std::optional<std::string> disabledReason;
    std::int64_t consecutiveFailures = 0;
    std::int64_t runCount = 0;
    std::optional<std::string> expiresAt;
    std::optional<std::int64_t> maxRuns;
    bool supervise = false;
    std::string createdAt;
    std::string updatedAt;

    [[nodiscard]] ScheduleRowView toTimingInput() const;
};

struct TriggerInputRow {
    std::string id;
    std::string inputId;
    std::string runId;
    std::string nodeId;
    nlohmann::json payload = nlohmann::json::object();
    bool processed = false;
    std::optional<std::string> processedAt;
    std::optional<std::string> cursor;
    std::string createdAt;
    std::string updatedAt;
};

struct TriggerWorkflowRow {
    std::string id;
    std::string userId;
    std::string projectId;
    std::string name;
    std::string graphJson;
};

struct TriggerBoundsResult {
    bool allowed = true;
    std::optional<std::string> reason; // "expired" | "max_runs"
};

struct TriggerOutcome {
    std::optional<std::string> error;
    bool stampFiredAt = false;
    std::string firedAt;
};

struct FireInputResult {
    std::string inputId;
    TriggerRegistrationRow registration;
};

struct CancelJobResult {
    bool transitioned = false;
    std::string jobId;
    std::string projectId;
    nlohmann::json response = nlohmann::json::object();
};

// Maps a workflow node type to its trigger kind ("webhook" | "schedule" | "file_watch" | "manual").
std::optional<std::string_view> triggerKindForNodeType(std::string_view nodeType) noexcept;

// Current wall-clock UTC milliseconds.
std::int64_t nowEpochMs() noexcept;

// Reconciles `trigger_registrations` for `workflowId` against `graphJson`.
// Caller owns the transaction (runs inside commitSave / createDocument).
// Preserves `enabled` on existing rows and webhook tokens/secrets without rotating.
bool syncWorkflowTriggers(sqlite3* db, const std::string& userId, const std::string& workflowId, const std::string& graphJson,
                          std::int64_t nowMs = nowEpochMs());

// Appends one row to `run_events` with the next monotonic sequence number for `runId`.
bool appendRunEvent(sqlite3* db, const std::string& runId, const std::string& eventType, const nlohmann::json& payload,
                    const std::optional<std::string>& nodeId = std::nullopt, const std::string& nowIso = {});

// Wire-format serializers matching `triggers.listByWorkflow` and `jobs.triggersRunning`.
nlohmann::json toEditorRegistrationJson(const TriggerRegistrationRow& reg, std::int64_t nowMs = nowEpochMs());
nlohmann::json toRunningRegistrationJson(const TriggerRegistrationRow& reg);

// Query / mutation operations for daemon RPCs (throw `store::Refusal` on domain refusal).
nlohmann::json listByWorkflow(sqlite3* db, const std::string& userId, const std::string& workflowId, std::int64_t nowMs = nowEpochMs());
nlohmann::json listRunning(sqlite3* db, const std::string& userId);
nlohmann::json startTrigger(sqlite3* db, const std::string& userId, const std::string& id, std::int64_t nowMs = nowEpochMs());
nlohmann::json stopTrigger(sqlite3* db, const std::string& userId, const std::string& id);
FireInputResult prepareManualFire(sqlite3* db, const std::string& userId, const std::string& registrationId, const nlohmann::json& payload,
                                  const std::optional<std::string>& idempotencyKey, std::int64_t nowMs = nowEpochMs());
CancelJobResult cancelJob(sqlite3* db, const std::string& userId, const std::string& id);

// Low-level persistence helpers used by TriggerService.
std::optional<TriggerRegistrationRow> getRegistration(sqlite3* db, const std::string& id);
std::optional<TriggerRegistrationRow> findRegistrationByWorkflowNode(sqlite3* db, const std::string& workflowId, const std::string& nodeId);
std::vector<TriggerRegistrationRow> listEnabledByKind(sqlite3* db, const std::string& kind);
std::vector<TriggerRegistrationRow> listAllEnabled(sqlite3* db);
bool hasEnabledTriggers(sqlite3* db);

// Idempotent insert into `trigger_inputs` (`ON CONFLICT(input_id) DO NOTHING`).
// Returns true if a new row was inserted, false if `inputId` already existed or insert failed.
bool deliverTriggerInput(sqlite3* db, const std::string& workflowId, const std::string& nodeId, const std::string& inputId,
                         const nlohmann::json& payload, std::int64_t nowMs = nowEpochMs());

std::vector<TriggerInputRow> findUnprocessedInputs(sqlite3* db, const std::string& workflowId, const std::string& nodeId, int limit = 100);
std::optional<TriggerInputRow> findUnprocessedInputByInputId(sqlite3* db, const std::string& inputId);
bool markInputProcessed(sqlite3* db, const std::string& id, const std::string& nowIso);

// Patch only the fields present in `patch` (`enabled`, `cursor`, `last_fired_at`, `last_error`,
// `disabled_reason`, `consecutive_failures`, `run_count`) and always stamp `updated_at`.
bool updateRegistrationColumns(sqlite3* db, const std::string& id, const nlohmann::json& patch);

std::optional<TriggerWorkflowRow> loadWorkflow(sqlite3* db, const std::string& userId, const std::string& workflowId);
std::optional<std::string> findNodeTypeInGraph(const std::string& graphJson, const std::string& nodeId);

// Pure settle/bounds helpers (matching `packages/websocket/src/triggers/settle.ts`).
TriggerBoundsResult checkTriggerBounds(const TriggerRegistrationRow& reg, std::int64_t nowMs);
std::optional<std::string> settleTriggerOutcome(TriggerRegistrationRow& reg, const TriggerOutcome& outcome);
nlohmann::json triggerRunParams(const TriggerRegistrationRow& reg, std::int64_t nowMs);

// `nodetool_jobs` creation and conditional terminal update.
bool createJobRow(sqlite3* db, const std::string& jobId, const std::string& userId, const std::string& workflowId, const std::string& projectId,
                  const std::string& name, const std::string& graphJson, const nlohmann::json& params, const std::string& nowIso);
bool finishJobRow(sqlite3* db, const std::string& jobId, const std::string& status, const std::optional<std::string>& error,
                  const std::string& nowIso);

} // namespace nodetool::daemon::server::triggers
