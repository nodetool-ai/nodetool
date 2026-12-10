#include "trigger_store.h"

#include "save_sql.h"
#include "store_common.h"

#include "nodetool/daemon/transport.h"
#include "nodetool/daemon/wire/paths.h"

#include <chrono>
#include <set>
#include <unordered_map>
#include <utility>

namespace nodetool::daemon::server::triggers {

namespace {

using Json = nlohmann::json;
using savesql::Cell;
using savesql::Row;
using savesql::Statement;
using wire::ErrorCode;

std::string randomHex48() {
    return transport::randomHex32() + transport::randomHex32().substr(0, 16);
}

std::string randomHex64() {
    return transport::randomHex32() + transport::randomHex32();
}

Json parseObjectOrEmpty(const std::optional<std::string>& raw) {
    if (!raw || raw->empty()) return Json::object();
    Json parsed = Json::parse(*raw, nullptr, false);
    if (!parsed.is_object()) return Json::object();
    return parsed;
}

TriggerRegistrationRow rowToRegistration(const Row& row) {
    TriggerRegistrationRow out;
    out.id = savesql::textOf(row, "id");
    out.userId = savesql::textOf(row, "user_id");
    out.workflowId = savesql::textOf(row, "workflow_id");
    out.nodeId = savesql::textOf(row, "node_id");
    out.kind = savesql::textOf(row, "kind");
    out.configJson = parseObjectOrEmpty(savesql::optionalText(row, "config_json"));
    out.enabled = savesql::integerOf(row, "enabled") != 0;
    out.cursor = savesql::optionalText(row, "cursor");
    out.lastFiredAt = savesql::optionalText(row, "last_fired_at");
    out.lastError = savesql::optionalText(row, "last_error");
    out.disabledReason = savesql::optionalText(row, "disabled_reason");
    out.consecutiveFailures = savesql::integerOf(row, "consecutive_failures");
    out.runCount = savesql::integerOf(row, "run_count");
    out.expiresAt = savesql::optionalText(row, "expires_at");
    const Cell maxRuns = savesql::cellOf(row, "max_runs");
    if (const auto* n = std::get_if<std::int64_t>(&maxRuns)) out.maxRuns = *n;
    out.supervise = savesql::integerOf(row, "supervise") != 0;
    out.createdAt = savesql::textOf(row, "created_at");
    out.updatedAt = savesql::textOf(row, "updated_at");
    return out;
}

TriggerInputRow rowToInput(const Row& row) {
    TriggerInputRow out;
    out.id = savesql::textOf(row, "id");
    out.inputId = savesql::textOf(row, "input_id");
    out.runId = savesql::textOf(row, "run_id");
    out.nodeId = savesql::textOf(row, "node_id");
    const auto payloadStr = savesql::optionalText(row, "payload_json");
    if (payloadStr && !payloadStr->empty()) {
        Json parsed = Json::parse(*payloadStr, nullptr, false);
        out.payload = parsed.is_discarded() ? Json::object() : std::move(parsed);
    } else {
        out.payload = Json::object();
    }
    out.processed = savesql::integerOf(row, "processed") != 0;
    out.processedAt = savesql::optionalText(row, "processed_at");
    out.cursor = savesql::optionalText(row, "cursor");
    out.createdAt = savesql::textOf(row, "created_at");
    out.updatedAt = savesql::textOf(row, "updated_at");
    return out;
}

Json extractNodeProps(const Json& node) {
    if (!node.is_object()) return Json::object();
    const auto propsIt = node.find("properties");
    if (propsIt != node.end() && propsIt->is_object()) return *propsIt;
    const auto dataIt = node.find("data");
    if (dataIt != node.end() && dataIt->is_object()) return *dataIt;
    return Json::object();
}

Json stripWebhookBookkeeping(const Json& config) {
    if (!config.is_object()) return Json::object();
    Json out = config;
    out.erase("webhook_token");
    out.erase("webhook_secret");
    out.erase("webhook_secret_hash");
    return out;
}

bool configPropsChanged(const TriggerRegistrationRow* previous, const Json& nextProps) {
    if (previous == nullptr) return true;
    return stripWebhookBookkeeping(previous->configJson) != nextProps;
}

void anchorCronCursor(TriggerRegistrationRow& reg, std::int64_t nowMs) {
    if (scheduleCronSettings(reg.toTimingInput()).has_value()) {
        reg.cursor = isoFromMs(nowMs);
    }
}

bool spentItsRuns(const TriggerRegistrationRow& reg) {
    return reg.maxRuns.has_value() && *reg.maxRuns > 0 && reg.runCount >= *reg.maxRuns;
}

TriggerRegistrationRow requireOwnedRegistration(sqlite3* db, const std::string& userId, const std::string& id) {
    auto found = store::findOwned(db, "trigger_registrations", userId, id);
    if (found.refusal) throw store::Refusal(std::move(found.refusal->error));
    if (!found.row) throw store::refuse(ErrorCode::NotFound, "Trigger registration not found");
    return rowToRegistration(*found.row);
}

Json toBackgroundJobJson(const Row& row) {
    const std::string status = savesql::textOf(row, "status");
    const auto startedAt = savesql::optionalText(row, "started_at");
    const bool isRunning = status == "running" || status == "scheduled";
    const bool isCompleted = status == "completed" || status == "failed" || status == "cancelled";
    return Json{
        {"job_id", savesql::textOf(row, "id")},
        {"project_id", savesql::textOf(row, "project_id")},
        {"status", status},
        {"workflow_id", savesql::textOf(row, "workflow_id")},
        {"created_at", startedAt ? Json(*startedAt) : Json(nullptr)},
        {"is_running", isRunning},
        {"is_completed", isCompleted},
    };
}

} // namespace

ScheduleRowView TriggerRegistrationRow::toTimingInput() const {
    return ScheduleRowView{
        kind,
        configJson,
        enabled,
        createdAt,
        cursor,
        lastFiredAt,
    };
}

std::optional<std::string_view> triggerKindForNodeType(std::string_view nodeType) noexcept {
    if (nodeType == "nodetool.triggers.WebhookTrigger") return "webhook";
    if (nodeType == "nodetool.triggers.IntervalTrigger") return "schedule";
    if (nodeType == kCronTriggerNodeType) return "schedule";
    if (nodeType == "nodetool.triggers.FileWatchTrigger") return "file_watch";
    if (nodeType == "nodetool.triggers.ManualTrigger") return "manual";
    if (nodeType == kEmailTriggerNodeType) return "schedule";
    return std::nullopt;
}

std::int64_t nowEpochMs() noexcept {
    using namespace std::chrono;
    return duration_cast<milliseconds>(system_clock::now().time_since_epoch()).count();
}

bool appendRunEvent(sqlite3* db, const std::string& runId, const std::string& eventType, const nlohmann::json& payload,
                    const std::optional<std::string>& nodeId, const std::string& nowIso) {
    std::int64_t nextSeq = 1;
    {
        Statement q(db, "SELECT COALESCE(MAX(seq), 0) + 1 AS next_seq FROM run_events WHERE run_id = ?");
        if (q.text(runId).row()) nextSeq = savesql::integerOf(q.all(), "next_seq");
        else if (q.failed()) return false;
    }
    const std::string stamp = nowIso.empty() ? store::nowIso() : nowIso;
    Statement insert(db, "INSERT INTO run_events (id, run_id, seq, event_type, event_time, node_id, payload) VALUES (?, ?, ?, ?, ?, ?, ?)");
    insert.text(transport::randomHex32())
        .text(runId)
        .integer(nextSeq)
        .text(eventType)
        .text(stamp)
        .cell(nodeId ? Cell(*nodeId) : Cell(nullptr))
        .text(payload.dump());
    return insert.done();
}

bool syncWorkflowTriggers(sqlite3* db, const std::string& userId, const std::string& workflowId, const std::string& graphJson,
                          std::int64_t nowMs) {
    struct Entry {
        std::string nodeId;
        std::string kind;
        Json props;
    };

    std::vector<Entry> entries;
    std::set<std::string> triggerNodeIds;
    const Json graph = Json::parse(graphJson, nullptr, false);
    if (graph.is_object()) {
        const auto nodesIt = graph.find("nodes");
        if (nodesIt != graph.end() && nodesIt->is_array()) {
            for (const auto& node : *nodesIt) {
                if (!node.is_object()) continue;
                const auto idIt = node.find("id");
                const auto typeIt = node.find("type");
                if (idIt == node.end() || !idIt->is_string() || typeIt == node.end() || !typeIt->is_string()) continue;
                const std::string nodeId = idIt->get<std::string>();
                const std::string nodeType = typeIt->get<std::string>();
                if (nodeId.empty() || nodeType.empty()) continue;
                const auto kind = triggerKindForNodeType(nodeType);
                if (!kind) continue;
                Json props = extractNodeProps(node);
                if (nodeType == kCronTriggerNodeType) {
                    if (!props.contains("cron_expr") || props["cron_expr"].is_null()) props["cron_expr"] = std::string(kDefaultCronExpr);
                    if (!props.contains("cron_tz") || props["cron_tz"].is_null()) props["cron_tz"] = std::string(kDefaultCronTz);
                }
                if (triggerNodeIds.insert(nodeId).second) {
                    entries.push_back(Entry{nodeId, std::string(*kind), std::move(props)});
                }
            }
        }
    }

    // Read existing rows for this workflow.
    std::vector<TriggerRegistrationRow> existing;
    std::unordered_map<std::string, std::size_t> existingByNode;
    {
        Statement q(db, "SELECT * FROM trigger_registrations WHERE workflow_id = ?");
        q.text(workflowId);
        while (q.row()) {
            TriggerRegistrationRow row = rowToRegistration(q.all());
            existingByNode[row.nodeId] = existing.size();
            existing.push_back(std::move(row));
        }
        if (q.failed()) return false;
    }

    const std::string stamp = isoFromMs(nowMs);
    for (const auto& entry : entries) {
        const auto it = existingByNode.find(entry.nodeId);
        const TriggerRegistrationRow* current = it == existingByNode.end() ? nullptr : &existing[it->second];
        const bool wasEnabled = current != nullptr && current->enabled;

        Json config = entry.props;
        if (entry.kind == "webhook") {
            std::string webhookToken;
            std::string webhookSecret;
            if (current != nullptr && current->configJson.is_object()) {
                if (const auto tokIt = current->configJson.find("webhook_token");
                    tokIt != current->configJson.end() && tokIt->is_string() && !tokIt->get<std::string>().empty()) {
                    webhookToken = tokIt->get<std::string>();
                }
                if (const auto secIt = current->configJson.find("webhook_secret");
                    secIt != current->configJson.end() && secIt->is_string() && !secIt->get<std::string>().empty()) {
                    webhookSecret = secIt->get<std::string>();
                }
            }
            if (webhookToken.empty()) webhookToken = randomHex48();
            if (webhookSecret.empty()) webhookSecret = randomHex64();
            config["webhook_token"] = webhookToken;
            config["webhook_secret"] = webhookSecret;
            config["webhook_secret_hash"] = wire::sha256Hex(webhookSecret);
        }

        const bool propsChanged = configPropsChanged(current, entry.props);

        std::optional<std::string> scheduleErr;
        if (entry.kind == "schedule") {
            const auto exprIt = entry.props.find("cron_expr");
            if (exprIt != entry.props.end() && exprIt->is_string()) {
                std::string tz(kDefaultCronTz);
                if (const auto tzIt = entry.props.find("cron_tz"); tzIt != entry.props.end() && tzIt->is_string()) {
                    tz = tzIt->get<std::string>();
                }
                scheduleErr = cronScheduleError(exprIt->get<std::string>(), tz);
            }
        }

        // Plain save never arms a new trigger; existing rows keep their enabled state unless invalid.
        const bool enabled = scheduleErr.has_value() ? false : wasEnabled;

        if (current != nullptr) {
            TriggerRegistrationRow updated = *current;
            updated.kind = entry.kind;
            updated.configJson = std::move(config);
            updated.enabled = enabled;
            if (propsChanged) updated.cursor = std::nullopt;
            if (scheduleErr) {
                updated.lastError = std::string(kInvalidSchedulePrefix) + *scheduleErr;
            } else if (updated.lastError && updated.lastError->starts_with(kInvalidSchedulePrefix)) {
                updated.lastError = std::nullopt;
            }
            if (propsChanged || (enabled && !wasEnabled)) {
                anchorCronCursor(updated, nowMs);
            }
            Statement upd(db, "UPDATE trigger_registrations SET kind = ?, config_json = ?, enabled = ?, cursor = ?, last_error = ?, updated_at = ? "
                              "WHERE id = ?");
            upd.text(updated.kind)
                .text(updated.configJson.dump())
                .integer(updated.enabled ? 1 : 0)
                .cell(updated.cursor ? Cell(*updated.cursor) : Cell(nullptr))
                .cell(updated.lastError ? Cell(*updated.lastError) : Cell(nullptr))
                .text(stamp)
                .text(updated.id);
            if (!upd.done()) return false;
        } else {
            const std::string newId = transport::randomHex32();
            const std::optional<std::string> errCell =
                scheduleErr ? std::optional<std::string>(std::string(kInvalidSchedulePrefix) + *scheduleErr) : std::nullopt;
            Statement ins(db, "INSERT INTO trigger_registrations (id, user_id, workflow_id, node_id, kind, config_json, enabled, cursor, last_error, "
                              "consecutive_failures, run_count, supervise, created_at, updated_at) "
                              "VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, 0, 0, 0, ?, ?)");
            ins.text(newId)
                .text(userId)
                .text(workflowId)
                .text(entry.nodeId)
                .text(entry.kind)
                .text(config.dump())
                .integer(enabled ? 1 : 0)
                .cell(errCell ? Cell(*errCell) : Cell(nullptr))
                .text(stamp)
                .text(stamp);
            if (!ins.done()) return false;
        }
    }

    // Delete rows for removed trigger nodes.
    for (const auto& reg : existing) {
        if (triggerNodeIds.find(reg.nodeId) == triggerNodeIds.end()) {
            Statement del(db, "DELETE FROM trigger_registrations WHERE id = ?");
            if (!del.text(reg.id).done()) return false;
        }
    }

    return true;
}

nlohmann::json toEditorRegistrationJson(const TriggerRegistrationRow& reg, std::int64_t /*nowMs*/) {
    const auto timingInput = reg.toTimingInput();
    const auto cron = scheduleCronSettings(timingInput);
    const auto interval = scheduleIntervalSeconds(timingInput);
    const auto nextFire = nextFireAtIso(timingInput);
    const bool isWebhook = reg.kind == "webhook";
    Json webhookToken = nullptr;
    Json webhookSecret = nullptr;
    if (isWebhook && reg.configJson.is_object()) {
        if (const auto it = reg.configJson.find("webhook_token"); it != reg.configJson.end() && it->is_string()) webhookToken = *it;
        if (const auto it = reg.configJson.find("webhook_secret"); it != reg.configJson.end() && it->is_string()) webhookSecret = *it;
    }
    return Json{
        {"id", reg.id},
        {"workflow_id", reg.workflowId},
        {"node_id", reg.nodeId},
        {"kind", reg.kind},
        {"enabled", reg.enabled},
        {"last_fired_at", reg.lastFiredAt ? Json(*reg.lastFiredAt) : Json(nullptr)},
        {"last_error", reg.lastError ? Json(*reg.lastError) : Json(nullptr)},
        {"disabled_reason", reg.disabledReason ? Json(*reg.disabledReason) : Json(nullptr)},
        {"consecutive_failures", reg.consecutiveFailures},
        {"run_count", reg.runCount},
        {"expires_at", reg.expiresAt ? Json(*reg.expiresAt) : Json(nullptr)},
        {"max_runs", reg.maxRuns ? Json(*reg.maxRuns) : Json(nullptr)},
        {"next_fire_at", nextFire ? Json(*nextFire) : Json(nullptr)},
        {"interval_seconds", interval ? Json(*interval) : Json(nullptr)},
        {"cron_expr", cron ? Json(cron->expr) : Json(nullptr)},
        {"cron_tz", cron ? Json(cron->timezone) : Json(nullptr)},
        {"webhook_token", std::move(webhookToken)},
        {"webhook_secret", std::move(webhookSecret)},
    };
}

nlohmann::json toRunningRegistrationJson(const TriggerRegistrationRow& reg) {
    return Json{
        {"id", reg.id},
        {"workflow_id", reg.workflowId},
        {"node_id", reg.nodeId},
        {"kind", reg.kind},
        {"enabled", reg.enabled},
        {"last_fired_at", reg.lastFiredAt ? Json(*reg.lastFiredAt) : Json(nullptr)},
        {"last_error", reg.lastError ? Json(*reg.lastError) : Json(nullptr)},
        {"disabled_reason", reg.disabledReason ? Json(*reg.disabledReason) : Json(nullptr)},
        {"consecutive_failures", reg.consecutiveFailures},
        {"run_count", reg.runCount},
        {"expires_at", reg.expiresAt ? Json(*reg.expiresAt) : Json(nullptr)},
        {"max_runs", reg.maxRuns ? Json(*reg.maxRuns) : Json(nullptr)},
    };
}

nlohmann::json listByWorkflow(sqlite3* db, const std::string& userId, const std::string& workflowId, std::int64_t nowMs) {
    std::string resolvedWorkflowId = workflowId;
    if (store::isShortId(workflowId)) {
        auto found = store::findOwned(db, "nodetool_workflows", userId, workflowId);
        if (found.refusal) throw store::Refusal(std::move(found.refusal->error));
        if (found.row) resolvedWorkflowId = savesql::textOf(*found.row, "id");
    }
    Json arr = Json::array();
    Statement q(db, "SELECT * FROM trigger_registrations WHERE workflow_id = ? AND user_id = ? ORDER BY created_at ASC");
    q.text(resolvedWorkflowId).text(userId);
    while (q.row()) {
        arr.push_back(toEditorRegistrationJson(rowToRegistration(q.all()), nowMs));
    }
    store::requireOk(db, q, "reading trigger registrations for workflow");
    return Json{{"triggers", std::move(arr)}};
}

nlohmann::json listRunning(sqlite3* db, const std::string& userId) {
    Json arr = Json::array();
    Statement q(db, "SELECT * FROM trigger_registrations WHERE user_id = ? AND (enabled = 1 OR disabled_reason IS NOT NULL) ORDER BY created_at ASC");
    q.text(userId);
    while (q.row()) {
        arr.push_back(toRunningRegistrationJson(rowToRegistration(q.all())));
    }
    store::requireOk(db, q, "reading running trigger registrations");
    return Json{{"triggers", std::move(arr)}};
}

nlohmann::json startTrigger(sqlite3* db, const std::string& userId, const std::string& id, std::int64_t nowMs) {
    savesql::Transaction tx(db);
    if (!tx.open()) throw store::refuse(ErrorCode::Busy, "the database is busy");

    TriggerRegistrationRow reg = requireOwnedRegistration(db, userId, id);
    const bool wasEnabled = reg.enabled;
    const auto cron = scheduleCronSettings(reg.toTimingInput());
    if (cron) {
        if (const auto err = cronScheduleError(cron->expr, cron->timezone)) {
            throw store::refuse(ErrorCode::Validation, *err);
        }
    }

    reg.enabled = true;
    reg.disabledReason = std::nullopt;
    reg.consecutiveFailures = 0;
    if (!wasEnabled) {
        anchorCronCursor(reg, nowMs);
    }
    const std::string stamp = isoFromMs(nowMs);
    reg.updatedAt = stamp;

    Statement upd(db, "UPDATE trigger_registrations SET enabled = 1, disabled_reason = NULL, consecutive_failures = 0, cursor = ?, updated_at = ? "
                      "WHERE id = ? AND user_id = ?");
    upd.cell(reg.cursor ? Cell(*reg.cursor) : Cell(nullptr)).text(stamp).text(reg.id).text(userId);
    if (!upd.done()) throw store::refuse(ErrorCode::Internal, std::string("failed to start trigger: ") + sqlite3_errmsg(db));

    if (!wasEnabled) {
        if (!appendRunEvent(db, reg.workflowId, "TriggerRegistered",
                            Json{{"registration_id", reg.id}, {"workflow_id", reg.workflowId}, {"kind", reg.kind}},
                            reg.nodeId, stamp)) {
            throw store::refuse(ErrorCode::Internal, std::string("failed to record TriggerRegistered event: ") + sqlite3_errmsg(db));
        }
    }

    if (!tx.commit()) throw store::refuse(ErrorCode::Internal, "failed to commit trigger start");
    return toRunningRegistrationJson(reg);
}

nlohmann::json stopTrigger(sqlite3* db, const std::string& userId, const std::string& id) {
    savesql::Transaction tx(db);
    if (!tx.open()) throw store::refuse(ErrorCode::Busy, "the database is busy");

    TriggerRegistrationRow reg = requireOwnedRegistration(db, userId, id);
    reg.enabled = false;
    reg.disabledReason = std::nullopt;
    const std::string stamp = store::nowIso();
    reg.updatedAt = stamp;

    Statement upd(db, "UPDATE trigger_registrations SET enabled = 0, disabled_reason = NULL, updated_at = ? WHERE id = ? AND user_id = ?");
    if (!upd.text(stamp).text(reg.id).text(userId).done()) {
        throw store::refuse(ErrorCode::Internal, std::string("failed to stop trigger: ") + sqlite3_errmsg(db));
    }
    if (!tx.commit()) throw store::refuse(ErrorCode::Internal, "failed to commit trigger stop");
    return toRunningRegistrationJson(reg);
}

FireInputResult prepareManualFire(sqlite3* db, const std::string& userId, const std::string& registrationId, const nlohmann::json& payload,
                                  const std::optional<std::string>& idempotencyKey, std::int64_t nowMs) {
    savesql::Transaction tx(db);
    if (!tx.open()) throw store::refuse(ErrorCode::Busy, "the database is busy");

    TriggerRegistrationRow reg = requireOwnedRegistration(db, userId, registrationId);
    if (!reg.enabled) {
        throw store::refuse(ErrorCode::Validation, "Trigger is not active — activate it before firing");
    }

    const std::string inputId = idempotencyKey.has_value()
        ? ("manual:" + reg.id + ":" + *idempotencyKey)
        : transport::randomHex32();

    const std::string stamp = isoFromMs(nowMs);
    Statement ins(db, "INSERT INTO trigger_inputs (id, input_id, run_id, node_id, payload_json, processed, processed_at, cursor, created_at, updated_at) "
                      "VALUES (?, ?, ?, ?, ?, 0, NULL, NULL, ?, ?) ON CONFLICT(input_id) DO NOTHING");
    ins.text(transport::randomHex32())
        .text(inputId)
        .text(reg.workflowId)
        .text(reg.nodeId)
        .text(payload.is_null() ? std::string("{}") : payload.dump())
        .text(stamp)
        .text(stamp);
    if (!ins.done()) {
        throw store::refuse(ErrorCode::Internal, std::string("failed to deliver manual trigger input: ") + sqlite3_errmsg(db));
    }
    if (sqlite3_changes(db) == 0) {
        // Check if it was already processed.
        Statement check(db, "SELECT processed FROM trigger_inputs WHERE input_id = ?");
        if (check.text(inputId).row() && savesql::integerOf(check.all(), "processed") != 0) {
            throw store::refuse(ErrorCode::Conflict, "This idempotency key was already fired");
        }
    }

    if (!tx.commit()) throw store::refuse(ErrorCode::Internal, "failed to commit manual trigger fire");
    return FireInputResult{inputId, std::move(reg)};
}

CancelJobResult cancelJob(sqlite3* db, const std::string& userId, const std::string& id) {
    savesql::Transaction tx(db);
    if (!tx.open()) throw store::refuse(ErrorCode::Busy, "the database is busy");

    auto found = store::findOwned(db, "nodetool_jobs", userId, id);
    if (found.refusal) throw store::Refusal(std::move(found.refusal->error));
    if (!found.row) throw store::refuse(ErrorCode::NotFound, "Job not found");
    const std::string jobId = savesql::textOf(*found.row, "id");
    const std::string projectId = savesql::textOf(*found.row, "project_id");
    const std::string stamp = store::nowIso();

    Statement upd(db, "UPDATE nodetool_jobs SET status = 'cancelled', finished_at = ?, updated_at = ? "
                      "WHERE id = ? AND user_id = ? AND status NOT IN ('completed', 'failed', 'cancelled')");
    if (!upd.text(stamp).text(stamp).text(jobId).text(userId).done()) {
        throw store::refuse(ErrorCode::Internal, std::string("failed to cancel job: ") + sqlite3_errmsg(db));
    }
    const bool transitioned = sqlite3_changes(db) > 0;

    Row current = *found.row;
    {
        Statement reread(db, "SELECT * FROM nodetool_jobs WHERE id = ? AND user_id = ?");
        if (reread.text(jobId).text(userId).row()) current = reread.all();
    }
    if (!tx.commit()) throw store::refuse(ErrorCode::Internal, "failed to commit job cancel");

    return CancelJobResult{transitioned, jobId, projectId, toBackgroundJobJson(current)};
}

std::optional<TriggerRegistrationRow> getRegistration(sqlite3* db, const std::string& id) {
    Statement q(db, "SELECT * FROM trigger_registrations WHERE id = ?");
    if (!q.text(id).row()) return std::nullopt;
    return rowToRegistration(q.all());
}

std::optional<TriggerRegistrationRow> findRegistrationByWorkflowNode(sqlite3* db, const std::string& workflowId, const std::string& nodeId) {
    Statement q(db, "SELECT * FROM trigger_registrations WHERE workflow_id = ? AND node_id = ?");
    if (!q.text(workflowId).text(nodeId).row()) return std::nullopt;
    return rowToRegistration(q.all());
}

std::vector<TriggerRegistrationRow> listEnabledByKind(sqlite3* db, const std::string& kind) {
    std::vector<TriggerRegistrationRow> out;
    Statement q(db, "SELECT * FROM trigger_registrations WHERE kind = ? AND enabled = 1 ORDER BY created_at ASC");
    q.text(kind);
    while (q.row()) out.push_back(rowToRegistration(q.all()));
    return out;
}

std::vector<TriggerRegistrationRow> listAllEnabled(sqlite3* db) {
    std::vector<TriggerRegistrationRow> out;
    Statement q(db, "SELECT * FROM trigger_registrations WHERE enabled = 1 ORDER BY created_at ASC");
    while (q.row()) out.push_back(rowToRegistration(q.all()));
    return out;
}

bool hasEnabledTriggers(sqlite3* db) {
    Statement q(db, "SELECT 1 FROM trigger_registrations WHERE enabled = 1 LIMIT 1");
    return q.row();
}

bool deliverTriggerInput(sqlite3* db, const std::string& workflowId, const std::string& nodeId, const std::string& inputId,
                         const nlohmann::json& payload, std::int64_t nowMs) {
    const std::string stamp = isoFromMs(nowMs);
    Statement ins(db, "INSERT INTO trigger_inputs (id, input_id, run_id, node_id, payload_json, processed, processed_at, cursor, created_at, updated_at) "
                      "VALUES (?, ?, ?, ?, ?, 0, NULL, NULL, ?, ?) ON CONFLICT(input_id) DO NOTHING");
    ins.text(transport::randomHex32())
        .text(inputId)
        .text(workflowId)
        .text(nodeId)
        .text(payload.is_null() ? std::string("{}") : payload.dump())
        .text(stamp)
        .text(stamp);
    return ins.done() && sqlite3_changes(db) > 0;
}

std::vector<TriggerInputRow> findUnprocessedInputs(sqlite3* db, const std::string& workflowId, const std::string& nodeId, int limit) {
    std::vector<TriggerInputRow> out;
    Statement q(db, "SELECT * FROM trigger_inputs WHERE run_id = ? AND node_id = ? AND processed = 0 ORDER BY created_at ASC, id ASC LIMIT ?");
    q.text(workflowId).text(nodeId).integer(limit);
    while (q.row()) out.push_back(rowToInput(q.all()));
    return out;
}

std::optional<TriggerInputRow> findUnprocessedInputByInputId(sqlite3* db, const std::string& inputId) {
    Statement q(db, "SELECT * FROM trigger_inputs WHERE input_id = ? AND processed = 0 LIMIT 1");
    if (!q.text(inputId).row()) return std::nullopt;
    return rowToInput(q.all());
}

bool markInputProcessed(sqlite3* db, const std::string& id, const std::string& nowIso) {
    Statement upd(db, "UPDATE trigger_inputs SET processed = 1, processed_at = ?, updated_at = ? WHERE id = ?");
    return upd.text(nowIso).text(nowIso).text(id).done();
}

bool updateRegistrationColumns(sqlite3* db, const std::string& id, const nlohmann::json& patch) {
    if (!patch.is_object()) return false;
    std::string sql = "UPDATE trigger_registrations SET updated_at = ?";
    std::vector<Cell> values;
    values.emplace_back(store::nowIso());

    const auto addTextOrNull = [&](const char* key) {
        const auto it = patch.find(key);
        if (it == patch.end()) return;
        sql += ", ";
        sql += key;
        sql += " = ?";
        if (it->is_null()) values.emplace_back(nullptr);
        else if (it->is_string()) values.emplace_back(it->get<std::string>());
        else values.emplace_back(it->dump());
    };
    const auto addInt = [&](const char* key) {
        const auto it = patch.find(key);
        if (it == patch.end()) return;
        sql += ", ";
        sql += key;
        sql += " = ?";
        if (it->is_boolean()) values.emplace_back(std::int64_t{it->get<bool>() ? 1 : 0});
        else if (it->is_number_integer()) values.emplace_back(it->get<std::int64_t>());
        else values.emplace_back(std::int64_t{0});
    };

    addInt("enabled");
    addTextOrNull("cursor");
    addTextOrNull("last_fired_at");
    addTextOrNull("last_error");
    addTextOrNull("disabled_reason");
    addInt("consecutive_failures");
    addInt("run_count");

    sql += " WHERE id = ?";
    values.emplace_back(id);

    Statement upd(db, sql);
    for (const auto& cell : values) upd.cell(cell);
    return upd.done();
}

std::optional<TriggerWorkflowRow> loadWorkflow(sqlite3* db, const std::string& userId, const std::string& workflowId) {
    Statement q(db, "SELECT id, user_id, project_id, name, graph FROM nodetool_workflows WHERE id = ? AND user_id = ?");
    if (!q.text(workflowId).text(userId).row()) return std::nullopt;
    const Row row = q.all();
    return TriggerWorkflowRow{
        savesql::textOf(row, "id"),
        savesql::textOf(row, "user_id"),
        savesql::textOf(row, "project_id"),
        savesql::textOf(row, "name"),
        savesql::textOf(row, "graph"),
    };
}

std::optional<std::string> findNodeTypeInGraph(const std::string& graphJson, const std::string& nodeId) {
    const Json graph = Json::parse(graphJson, nullptr, false);
    if (!graph.is_object()) return std::nullopt;
    const auto nodesIt = graph.find("nodes");
    if (nodesIt == graph.end() || !nodesIt->is_array()) return std::nullopt;
    for (const auto& node : *nodesIt) {
        if (!node.is_object()) continue;
        const auto idIt = node.find("id");
        const auto typeIt = node.find("type");
        if (idIt != node.end() && idIt->is_string() && idIt->get<std::string>() == nodeId &&
            typeIt != node.end() && typeIt->is_string()) {
            return typeIt->get<std::string>();
        }
    }
    return std::nullopt;
}

TriggerBoundsResult checkTriggerBounds(const TriggerRegistrationRow& reg, std::int64_t nowMs) {
    if (reg.expiresAt && !reg.expiresAt->empty()) {
        if (const auto expiryMs = parseIsoMs(*reg.expiresAt)) {
            if (nowMs >= *expiryMs) return TriggerBoundsResult{false, std::string("expired")};
        }
    }
    if (spentItsRuns(reg)) return TriggerBoundsResult{false, std::string("max_runs")};
    return TriggerBoundsResult{true, std::nullopt};
}

std::optional<std::string> settleTriggerOutcome(TriggerRegistrationRow& reg, const TriggerOutcome& outcome) {
    if (outcome.stampFiredAt) reg.lastFiredAt = outcome.firedAt;
    reg.lastError = outcome.error;

    if (!outcome.error.has_value()) {
        reg.consecutiveFailures = 0;
        reg.runCount += 1;
        if (spentItsRuns(reg)) {
            reg.enabled = false;
            reg.disabledReason = "max_runs";
            return std::string("max_runs");
        }
        return std::nullopt;
    }

    reg.consecutiveFailures += 1;
    if (reg.consecutiveFailures >= kMaxConsecutiveFailures) {
        reg.enabled = false;
        reg.disabledReason = "failures";
        return std::string("failures");
    }
    return std::nullopt;
}

nlohmann::json triggerRunParams(const TriggerRegistrationRow& reg, std::int64_t nowMs) {
    return Json{
        {"last_fired_at", reg.lastFiredAt ? Json(*reg.lastFiredAt) : Json(nullptr)},
        {"now", isoFromMs(nowMs)},
        {"is_first_run", reg.runCount == 0},
    };
}

bool createJobRow(sqlite3* db, const std::string& jobId, const std::string& userId, const std::string& workflowId, const std::string& projectId,
                  const std::string& name, const std::string& graphJson, const nlohmann::json& params, const std::string& nowIso) {
    const std::string resolvedProject = projectId.empty() ? std::string("default") : projectId;
    Statement ins(db, "INSERT INTO nodetool_jobs (id, user_id, job_type, status, workflow_id, project_id, name, started_at, created_at, updated_at, "
                      "graph, params) VALUES (?, ?, 'workflow', 'running', ?, ?, ?, ?, ?, ?, ?, ?)");
    ins.text(jobId)
        .text(userId)
        .text(workflowId)
        .text(resolvedProject)
        .text(name)
        .text(nowIso)
        .text(nowIso)
        .text(nowIso)
        .text(graphJson)
        .text(params.dump());
    return ins.done();
}

bool finishJobRow(sqlite3* db, const std::string& jobId, const std::string& status, const std::optional<std::string>& error,
                  const std::string& nowIso) {
    const bool isCompleted = status == "completed";
    const bool isFailed = status == "failed";
    Statement upd(db, "UPDATE nodetool_jobs SET status = ?, finished_at = ?, updated_at = ?, "
                      "completed_at = CASE WHEN ? THEN ? ELSE completed_at END, "
                      "failed_at = CASE WHEN ? THEN ? ELSE failed_at END, "
                      "error = ?, error_message = ? "
                      "WHERE id = ? AND status NOT IN ('completed', 'failed', 'cancelled')");
    upd.text(status)
        .text(nowIso)
        .text(nowIso)
        .integer(isCompleted ? 1 : 0)
        .text(nowIso)
        .integer(isFailed ? 1 : 0)
        .text(nowIso)
        .cell(error ? Cell(*error) : Cell(nullptr))
        .cell(error ? Cell(*error) : Cell(nullptr))
        .text(jobId);
    return upd.done();
}

} // namespace nodetool::daemon::server::triggers
