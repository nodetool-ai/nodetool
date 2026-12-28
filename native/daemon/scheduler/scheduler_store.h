#pragma once

#include "trigger_cron.h"

#include "nodetool/daemon/client.h"
#include "nodetool/daemon/wire/errors.h"

#include <nlohmann/json.hpp>

#include <cstdint>
#include <exception>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

// Daemon-client persistence and domain rules for nodetool-scheduler (T7).
// Uses ONLY the daemon's generic row operations (`rows.get`, `rows.list`, `rows.write`)
// with zero direct SQLite access.
namespace nodetool::daemon::scheduler {

namespace triggers = nodetool::daemon::server::triggers;

inline constexpr int kMaxConsecutiveFailures = 5;
inline constexpr std::string_view kCronTriggerNodeType = "nodetool.triggers.ScheduleTrigger";
inline constexpr std::string_view kIntervalTriggerNodeType = "nodetool.triggers.IntervalTrigger";
inline constexpr std::string_view kEmailTriggerNodeType = "lib.mail.EmailTrigger";

struct Refusal : std::exception {
    explicit Refusal(wire::WireError err) : error(std::move(err)) {}
    [[nodiscard]] const char* what() const noexcept override { return error.message.c_str(); }
    wire::WireError error;
};

struct TriggerRegistrationRow {
    std::string id;
    std::string userId;
    std::string workflowId;
    std::string nodeId;
    std::string kind;
    nlohmann::json configJson = nlohmann::json::object();
    bool enabled = false;
    std::optional<std::string> cursor;
    // True when `cursor` was intentionally omitted (e.g. exceeded daemon maxPayloadBytes)
    // so callers distinguish an unavailable cursor from an absent cursor (ASTRA-R4-CORE-2).
    bool cursorUnavailable = false;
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

    [[nodiscard]] triggers::ScheduleRowView toTimingInput() const;
};

struct TriggerInputRow {
    std::string id;
    std::string inputId;
    std::string runId;
    std::string nodeId;
    nlohmann::json payload = nlohmann::json::object();
    // True when `payload_json` alone exceeded daemon maxPayloadBytes and only bounded metadata
    // was loaded so the scheduler can fail/resolve this input instead of starving younger inputs
    // (ASTRA-R4-CORE-7).
    bool payloadTooLarge = false;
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

struct InterruptedJobRow {
    std::string id;
    std::string userId;
    std::string workerId;
    std::string status;
};

struct PythonWorkerSettings {
    std::string url;
    std::string token;
    std::string cmd;
};

enum class DeliverInputStatus : std::uint8_t {
    Inserted,
    Duplicate,
    Failed,
};

struct DeliverInputResult {
    DeliverInputStatus status = DeliverInputStatus::Failed;
    std::optional<std::string> error;
};

struct BatchDeliverInputItem {
    std::string inputId;
    nlohmann::json payload = nlohmann::json::object();
};

std::int64_t nowEpochMs() noexcept;
std::string answeredProject(const std::string& userId, const std::string& projectId);
std::optional<std::string> findNodeTypeInGraph(const std::string& graphJson, const std::string& nodeId);

TriggerBoundsResult checkTriggerBounds(const TriggerRegistrationRow& reg, std::int64_t nowMs);
std::optional<std::string> settleTriggerOutcome(TriggerRegistrationRow& reg, const TriggerOutcome& outcome);
nlohmann::json triggerRunParams(const TriggerRegistrationRow& reg, std::int64_t nowMs);

nlohmann::json toEditorRegistrationJson(const TriggerRegistrationRow& reg, std::int64_t nowMs = nowEpochMs(),
                                        triggers::TimeZoneCache* tzCache = nullptr);
nlohmann::json toRunningRegistrationJson(const TriggerRegistrationRow& reg);

// Generic-row store adapter backed by one connected nodetool::daemon::Client.
// Thread affinity: single-threaded per instance (no internal synchronization).
// In SchedulerService::Impl, `store` is accessed synchronously on the opening thread during
// SchedulerService::open() before workerThread starts, and on workerThread only thereafter
// (Rule 9, ASTRA-R4-CORE-22).
class SchedulerStore {
public:
    explicit SchedulerStore(Client& client, triggers::TimeZoneCache* tzCache = nullptr)
        : m_client(client), m_tzCache(tzCache) {}

    nlohmann::json listByWorkflow(const std::string& userId, const std::string& workflowId, std::int64_t nowMs = nowEpochMs());
    nlohmann::json listRunning(const std::string& userId);
    nlohmann::json startTrigger(const std::string& userId, const std::string& id, std::int64_t nowMs = nowEpochMs());
    nlohmann::json stopTrigger(const std::string& userId, const std::string& id, std::int64_t nowMs = nowEpochMs());
    FireInputResult prepareManualFire(const std::string& userId, const std::string& registrationId, const nlohmann::json& payload,
                                      const std::optional<std::string>& idempotencyKey, std::int64_t nowMs = nowEpochMs());
    CancelJobResult cancelJob(const std::string& userId, const std::string& id, std::int64_t nowMs = nowEpochMs());

    std::optional<TriggerRegistrationRow> getRegistration(const std::string& id);
    // Bounded registration read omitting `cursor` and `config_json` so durable run accounting
    // (run_count, max_runs, consecutive_failures) always succeeds even with oversized cursors
    // (ASTRA-R4-CORE-2).
    std::optional<TriggerRegistrationRow> getRegistrationForSettlement(const std::string& id);
    std::vector<TriggerRegistrationRow> listEnabledByKind(const std::string& kind);
    std::vector<TriggerRegistrationRow> listAllEnabled();
    Result<std::vector<TriggerRegistrationRow>> listAllOwnersEnabledSql(const std::optional<std::string>& kindFilter = std::nullopt);
    Result<bool> hasEnabledTriggers();
    // Bounded O(1) existence probe across all owners (`SELECT 1 ... LIMIT 1`, ASTRA-R4-CORE-1).
    Result<bool> hasAnyOwnerEnabledTriggers();
    Result<std::vector<std::string>> listActiveTriggerOwners();
    Result<std::vector<InterruptedJobRow>> listInterruptedSchedulerJobs();
    Result<std::vector<std::pair<std::string, std::string>>> listEnabledTriggerKeysWithUnprocessedInputs();
    Result<std::vector<TriggerInputRow>> findUnprocessedInputsForKeys(
        const std::vector<std::pair<std::string, std::string>>& keys, int perKeyLimit);

    DeliverInputResult deliverTriggerInput(const std::string& workflowId, const std::string& nodeId, const std::string& inputId,
                                           const nlohmann::json& payload, std::int64_t nowMs = nowEpochMs());
    std::vector<DeliverInputResult> deliverTriggerInputsBatch(const std::string& workflowId, const std::string& nodeId,
                                                              const std::vector<BatchDeliverInputItem>& items,
                                                              std::int64_t nowMs = nowEpochMs());
    std::vector<TriggerInputRow> findUnprocessedInputs(const std::string& workflowId, const std::string& nodeId, int limit = 100);
    std::vector<TriggerInputRow> findAllUnprocessedInputs(int limit = 1000);
    std::optional<TriggerInputRow> findUnprocessedInputByInputId(const std::string& inputId);
    bool markInputProcessed(const std::string& id, const std::string& nowIso);
    bool claimInputForLaunch(const std::string& id, const std::string& jobId, const std::string& nowIso);
    bool releaseInputClaim(const std::string& id, const std::string& jobId);
    bool finalizeInputClaim(const std::string& id, const std::string& jobId);
    bool finalizeInputClaimByJobId(const std::string& jobId);

    bool updateRegistrationColumns(const std::string& id, const nlohmann::json& patch,
                                   const nlohmann::json& events = nlohmann::json::array());

    Result<std::optional<TriggerWorkflowRow>> loadWorkflowResult(const std::string& userId, const std::string& workflowId);
    std::optional<TriggerWorkflowRow> loadWorkflow(const std::string& userId, const std::string& workflowId);
    Result<PythonWorkerSettings> loadPythonWorkerSettings(const std::string& userId);

    bool createJobRow(const std::string& jobId, const std::string& userId, const std::string& workflowId, const std::string& projectId,
                      const std::string& name, const std::string& graphJson, const nlohmann::json& params, const std::string& nowIso,
                      const std::string& status = "running", const std::optional<std::string>& workerId = std::nullopt);
    bool markJobRunning(const std::string& jobId, const std::string& workerId, const std::string& nowIso);
    bool finishJobRow(const std::string& jobId, const std::string& status, const std::optional<std::string>& error,
                      const std::string& nowIso);

private:
    Result<nlohmann::json> sqlQueryRowsResult(const std::string& sql, const nlohmann::json& params = nlohmann::json::array());
    std::optional<nlohmann::json> sqlQueryRows(const std::string& sql, const nlohmann::json& params = nlohmann::json::array());
    nlohmann::json rowsGet(const std::string& kind, const std::string& id, const nlohmann::json& columns = nullptr);
    std::vector<nlohmann::json> rowsListAll(const std::string& kind, const nlohmann::json& where, const nlohmann::json& order,
                                            const nlohmann::json& columns = nullptr, int maxRows = 0);
    Result<Reply> rowsWrite(const nlohmann::json& body);
    TriggerRegistrationRow requireOwnedRegistration(const std::string& userId, const std::string& id);
    bool appendRunEvent(const std::string& runId, const std::string& eventType, const nlohmann::json& payload,
                        const std::optional<std::string>& nodeId, const std::string& nowIso);

    Client& m_client;
    triggers::TimeZoneCache* m_tzCache = nullptr;
};

} // namespace nodetool::daemon::scheduler
