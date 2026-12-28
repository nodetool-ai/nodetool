#include "scheduler_store.h"

#include "nodetool/daemon/transport.h"

#include <algorithm>
#include <chrono>
#include <utility>

namespace nodetool::daemon::scheduler {

namespace {

using Json = nlohmann::json;
using wire::ErrorCode;
using wire::WireError;

bool isShortId(std::string_view id) noexcept {
    return id.size() == 12 && std::all_of(id.begin(), id.end(), [](char c) {
        return (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f');
    });
}

// Exclusive upper bound for SQLite B-tree index prefix lookup on validated lowercase hex IDs.
// Since every byte in `prefix` is in '0'..'9' or 'a'..'f' (<= 0x66), incrementing the last
// character produces a strictly greater ASCII string without wrap-around.
std::string nextHexPrefix(std::string_view prefix) {
    std::string out(prefix);
    if (!out.empty()) out.back() = static_cast<char>(out.back() + 1);
    return out;
}

std::string colStr(const Json& arr, std::size_t idx) {
    if (!arr.is_array() || idx >= arr.size() || !arr[idx].is_string()) return {};
    return arr[idx].get<std::string>();
}

std::optional<std::string> colOptStr(const Json& arr, std::size_t idx) {
    if (!arr.is_array() || idx >= arr.size() || arr[idx].is_null()) return std::nullopt;
    if (arr[idx].is_string()) return arr[idx].get<std::string>();
    return arr[idx].dump();
}

std::int64_t colInt(const Json& arr, std::size_t idx, std::int64_t fallback = 0) {
    if (!arr.is_array() || idx >= arr.size() || arr[idx].is_null()) return fallback;
    if (arr[idx].is_number_integer()) return arr[idx].get<std::int64_t>();
    if (arr[idx].is_boolean()) return arr[idx].get<bool>() ? 1 : 0;
    return fallback;
}

std::optional<std::int64_t> colOptInt(const Json& arr, std::size_t idx) {
    if (!arr.is_array() || idx >= arr.size() || arr[idx].is_null()) return std::nullopt;
    if (arr[idx].is_number_integer()) return arr[idx].get<std::int64_t>();
    return std::nullopt;
}

Json colParseObj(const Json& arr, std::size_t idx) {
    if (!arr.is_array() || idx >= arr.size() || arr[idx].is_null()) return Json::object();
    if (arr[idx].is_object()) return arr[idx];
    if (arr[idx].is_string() && !arr[idx].get_ref<const std::string&>().empty()) {
        Json parsed = Json::parse(arr[idx].get_ref<const std::string&>(), nullptr, false);
        if (parsed.is_object()) return parsed;
    }
    return Json::object();
}

Json colParseAny(const Json& arr, std::size_t idx) {
    if (!arr.is_array() || idx >= arr.size() || arr[idx].is_null()) return Json::object();
    if (arr[idx].is_string()) {
        const auto& raw = arr[idx].get_ref<const std::string&>();
        if (raw.empty()) return Json::object();
        Json parsed = Json::parse(raw, nullptr, false);
        return parsed.is_discarded() ? Json::object() : parsed;
    }
    return arr[idx];
}

constexpr const char* kSelectRegistrationCols =
    "id, user_id, workflow_id, node_id, kind, config_json, enabled, cursor, last_fired_at, "
    "last_error, disabled_reason, consecutive_failures, run_count, expires_at, max_runs, "
    "supervise, created_at, updated_at";

constexpr const char* kSelectRegistrationColsWithoutCursor =
    "id, user_id, workflow_id, node_id, kind, config_json, enabled, NULL, last_fired_at, "
    "last_error, disabled_reason, consecutive_failures, run_count, expires_at, max_runs, "
    "supervise, created_at, updated_at";

constexpr const char* kSelectRunningRegistrationCols =
    "id, user_id, workflow_id, node_id, kind, NULL, enabled, NULL, last_fired_at, "
    "last_error, disabled_reason, consecutive_failures, run_count, expires_at, max_runs, "
    "supervise, created_at, updated_at";

Json registrationColumnsWithoutCursor() {
    return Json::array({"id", "user_id", "workflow_id", "node_id", "kind", "config_json", "enabled",
                        "last_fired_at", "last_error", "disabled_reason", "consecutive_failures",
                        "run_count", "expires_at", "max_runs", "supervise", "created_at", "updated_at"});
}

Json settlementRegistrationColumns() {
    return Json::array({"id", "user_id", "workflow_id", "node_id", "kind", "enabled",
                        "last_fired_at", "last_error", "disabled_reason", "consecutive_failures",
                        "run_count", "expires_at", "max_runs", "supervise", "created_at", "updated_at"});
}

bool isTooLargeError(const Error& err) noexcept {
    if (err.code != Errc::Invalid) return false;
    return err.message.find("payload limit") != std::string::npos ||
           err.message.find("frame limit") != std::string::npos ||
           err.subject.find("\"limit\"") != std::string::npos;
}

bool isTooLargeWireError(const WireError& err) noexcept {
    return err.code == ErrorCode::TooLarge ||
           err.message.find("payload limit") != std::string::npos ||
           err.message.find("frame limit") != std::string::npos;
}

TriggerRegistrationRow sqlRowToRegistration(const Json& arr) {
    TriggerRegistrationRow out;
    out.id = colStr(arr, 0);
    out.userId = colStr(arr, 1);
    out.workflowId = colStr(arr, 2);
    out.nodeId = colStr(arr, 3);
    out.kind = colStr(arr, 4);
    out.configJson = colParseObj(arr, 5);
    out.enabled = colInt(arr, 6) != 0;
    out.cursor = colOptStr(arr, 7);
    out.lastFiredAt = colOptStr(arr, 8);
    out.lastError = colOptStr(arr, 9);
    out.disabledReason = colOptStr(arr, 10);
    out.consecutiveFailures = colInt(arr, 11);
    out.runCount = colInt(arr, 12);
    out.expiresAt = colOptStr(arr, 13);
    out.maxRuns = colOptInt(arr, 14);
    out.supervise = colInt(arr, 15) != 0;
    out.createdAt = colStr(arr, 16);
    out.updatedAt = colStr(arr, 17);
    return out;
}

TriggerInputRow sqlRowToInput(const Json& arr) {
    TriggerInputRow out;
    out.id = colStr(arr, 0);
    out.inputId = colStr(arr, 1);
    out.runId = colStr(arr, 2);
    out.nodeId = colStr(arr, 3);
    out.payload = colParseAny(arr, 4);
    out.processed = colInt(arr, 5) != 0;
    out.processedAt = colOptStr(arr, 6);
    out.cursor = colOptStr(arr, 7);
    out.createdAt = colStr(arr, 8);
    out.updatedAt = colStr(arr, 9);
    return out;
}

TriggerInputRow sqlRowToInputMetadataOnly(const Json& arr) {
    TriggerInputRow out;
    out.id = colStr(arr, 0);
    out.inputId = colStr(arr, 1);
    out.runId = colStr(arr, 2);
    out.nodeId = colStr(arr, 3);
    out.payload = Json::object();
    out.payloadTooLarge = true;
    out.processed = colInt(arr, 4) != 0;
    out.processedAt = colOptStr(arr, 5);
    out.cursor = colOptStr(arr, 6);
    out.createdAt = colStr(arr, 7);
    out.updatedAt = colStr(arr, 8);
    return out;
}

Bytes bytesOf(std::string_view text) {
    std::vector<std::byte> out(text.size());
    std::transform(text.begin(), text.end(), out.begin(), [](char c) { return static_cast<std::byte>(c); });
    return Bytes(std::move(out));
}

std::string payloadText(const Reply& reply) {
    const auto view = reply.payload.view();
    // NOLINTNEXTLINE(cppcoreguidelines-pro-type-reinterpret-cast): UTF-8 JSON bytes
    return std::string(reinterpret_cast<const char*>(view.data()), view.size());
}

WireError mapClientError(const Error& err) {
    ErrorCode code = ErrorCode::Internal;
    switch (err.code) {
    case Errc::Invalid:
        code = ErrorCode::Validation;
        break;
    case Errc::NotFound:
        code = ErrorCode::NotFound;
        break;
    case Errc::Conflict:
        code = ErrorCode::Conflict;
        break;
    case Errc::NotGranted:
        code = ErrorCode::GrantDenied;
        break;
    case Errc::Busy:
        code = ErrorCode::Busy;
        break;
    case Errc::Unsupported:
        code = ErrorCode::Unsupported;
        break;
    case Errc::Cancelled:
        code = ErrorCode::Cancelled;
        break;
    case Errc::Offline:
        code = ErrorCode::ShuttingDown;
        break;
    default:
        code = ErrorCode::Internal;
        break;
    }
    return WireError::make(code, err.message);
}

std::string strField(const Json& obj, const char* key) {
    if (!obj.is_object()) return {};
    const auto it = obj.find(key);
    return (it != obj.end() && it->is_string()) ? it->get<std::string>() : std::string();
}

std::optional<std::string> optStrField(const Json& obj, const char* key) {
    if (!obj.is_object()) return std::nullopt;
    const auto it = obj.find(key);
    if (it == obj.end() || it->is_null()) return std::nullopt;
    if (it->is_string()) return it->get<std::string>();
    return it->dump();
}

std::int64_t intField(const Json& obj, const char* key, std::int64_t fallback = 0) {
    if (!obj.is_object()) return fallback;
    const auto it = obj.find(key);
    if (it == obj.end() || it->is_null()) return fallback;
    if (it->is_number_integer()) return it->get<std::int64_t>();
    if (it->is_boolean()) return it->get<bool>() ? 1 : 0;
    return fallback;
}

std::optional<std::int64_t> optIntField(const Json& obj, const char* key) {
    if (!obj.is_object()) return std::nullopt;
    const auto it = obj.find(key);
    if (it == obj.end() || it->is_null()) return std::nullopt;
    if (it->is_number_integer()) return it->get<std::int64_t>();
    return std::nullopt;
}

Json parseObjectField(const Json& obj, const char* key) {
    if (!obj.is_object()) return Json::object();
    const auto it = obj.find(key);
    if (it == obj.end() || it->is_null()) return Json::object();
    if (it->is_object()) return *it;
    if (it->is_string() && !it->get_ref<const std::string&>().empty()) {
        Json parsed = Json::parse(it->get_ref<const std::string&>(), nullptr, false);
        if (parsed.is_object()) return parsed;
    }
    return Json::object();
}

Json parseAnyJsonField(const Json& obj, const char* key) {
    if (!obj.is_object()) return Json::object();
    const auto it = obj.find(key);
    if (it == obj.end() || it->is_null()) return Json::object();
    if (it->is_string()) {
        const auto& raw = it->get_ref<const std::string&>();
        if (raw.empty()) return Json::object();
        Json parsed = Json::parse(raw, nullptr, false);
        return parsed.is_discarded() ? Json::object() : parsed;
    }
    return *it;
}

TriggerRegistrationRow jsonToRegistration(const Json& row) {
    TriggerRegistrationRow out;
    out.id = strField(row, "id");
    out.userId = strField(row, "user_id");
    out.workflowId = strField(row, "workflow_id");
    out.nodeId = strField(row, "node_id");
    out.kind = strField(row, "kind");
    out.configJson = parseObjectField(row, "config_json");
    out.enabled = intField(row, "enabled") != 0;
    out.cursor = optStrField(row, "cursor");
    out.lastFiredAt = optStrField(row, "last_fired_at");
    out.lastError = optStrField(row, "last_error");
    out.disabledReason = optStrField(row, "disabled_reason");
    out.consecutiveFailures = intField(row, "consecutive_failures");
    out.runCount = intField(row, "run_count");
    out.expiresAt = optStrField(row, "expires_at");
    out.maxRuns = optIntField(row, "max_runs");
    out.supervise = intField(row, "supervise") != 0;
    out.createdAt = strField(row, "created_at");
    out.updatedAt = strField(row, "updated_at");
    return out;
}

TriggerInputRow jsonToInput(const Json& row) {
    TriggerInputRow out;
    out.id = strField(row, "id");
    out.inputId = strField(row, "input_id");
    out.runId = strField(row, "run_id");
    out.nodeId = strField(row, "node_id");
    out.payload = parseAnyJsonField(row, "payload_json");
    out.processed = intField(row, "processed") != 0;
    out.processedAt = optStrField(row, "processed_at");
    out.cursor = optStrField(row, "cursor");
    out.createdAt = strField(row, "created_at");
    out.updatedAt = strField(row, "updated_at");
    return out;
}

void anchorCronCursor(TriggerRegistrationRow& reg, std::int64_t nowMs) {
    if (triggers::scheduleCronSettings(reg.toTimingInput()).has_value()) {
        reg.cursor = triggers::isoFromMs(nowMs);
    }
}

bool spentItsRuns(const TriggerRegistrationRow& reg) {
    return reg.maxRuns.has_value() && *reg.maxRuns > 0 && reg.runCount >= *reg.maxRuns;
}

Json toBackgroundJobJson(const Json& row) {
    const std::string status = strField(row, "status");
    const auto startedAt = optStrField(row, "started_at");
    const bool isRunning = status == "running" || status == "scheduled";
    const bool isCompleted = status == "completed" || status == "failed" || status == "cancelled";
    return Json{
        {"job_id", strField(row, "id")},
        {"project_id", strField(row, "project_id")},
        {"status", status},
        {"workflow_id", strField(row, "workflow_id")},
        {"created_at", startedAt ? Json(*startedAt) : Json(nullptr)},
        {"is_running", isRunning},
        {"is_completed", isCompleted},
    };
}

} // namespace

triggers::ScheduleRowView TriggerRegistrationRow::toTimingInput() const {
    return triggers::ScheduleRowView{
        kind,
        configJson,
        enabled,
        createdAt,
        cursor,
        lastFiredAt,
    };
}

std::int64_t nowEpochMs() noexcept {
    using namespace std::chrono;
    return duration_cast<milliseconds>(system_clock::now().time_since_epoch()).count();
}

std::string answeredProject(const std::string& userId, const std::string& projectId) {
    return (projectId.empty() || projectId == "default") ? ("personal:" + userId) : projectId;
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
            // ASTRA-R4-CORE-11: treat empty node types as unresolved so malformed graphs are
            // never cached as ordinary schedules.
            const std::string& nodeType = typeIt->get_ref<const std::string&>();
            if (nodeType.empty()) return std::nullopt;
            return nodeType;
        }
    }
    return std::nullopt;
}

TriggerBoundsResult checkTriggerBounds(const TriggerRegistrationRow& reg, std::int64_t nowMs) {
    if (reg.expiresAt && !reg.expiresAt->empty()) {
        if (const auto expiryMs = triggers::parseIsoMs(*reg.expiresAt)) {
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

Json triggerRunParams(const TriggerRegistrationRow& reg, std::int64_t nowMs) {
    return Json{
        {"last_fired_at", reg.lastFiredAt ? Json(*reg.lastFiredAt) : Json(nullptr)},
        {"now", triggers::isoFromMs(nowMs)},
        {"is_first_run", reg.runCount == 0},
    };
}

Json toEditorRegistrationJson(const TriggerRegistrationRow& reg, std::int64_t /*nowMs*/,
                              triggers::TimeZoneCache* tzCache) {
    const auto timingInput = reg.toTimingInput();
    const auto cron = triggers::scheduleCronSettings(timingInput);
    const auto interval = triggers::scheduleIntervalSeconds(timingInput);
    const auto nextFire = triggers::nextFireAtIso(timingInput, tzCache);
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

Json toRunningRegistrationJson(const TriggerRegistrationRow& reg) {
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

Result<Json> SchedulerStore::sqlQueryRowsResult(const std::string& sql, const Json& params) {
    Json req{{"sql", sql}, {"params", params.is_array() ? params : Json::array()}};
    auto reply = m_client.call("sql.query", std::move(req)).wait();
    if (!reply) return reply.error();
    const std::string body = payloadText(reply.value());
    if (body.empty()) return Json::array();
    Json parsed = Json::parse(body, nullptr, false);
    if (parsed.is_discarded() || !parsed.is_array()) {
        return Error{Errc::Internal, "malformed sql.query response", {}};
    }
    return parsed;
}

std::optional<Json> SchedulerStore::sqlQueryRows(const std::string& sql, const Json& params) {
    auto res = sqlQueryRowsResult(sql, params);
    if (!res) return std::nullopt;
    return std::move(res).value();
}

Json SchedulerStore::rowsGet(const std::string& kind, const std::string& id, const Json& columns) {
    Json params{{"kind", kind}, {"id", id}};
    if (columns.is_array() && !columns.empty()) params["columns"] = columns;
    auto reply = m_client.call("rows.get", std::move(params)).wait();
    if (!reply) throw Refusal(mapClientError(reply.error()));
    const std::string body = payloadText(reply.value());
    if (body.empty()) return nullptr;
    Json parsed = Json::parse(body, nullptr, false);
    return parsed.is_discarded() ? Json(nullptr) : parsed;
}

std::vector<Json> SchedulerStore::rowsListAll(const std::string& kind, const Json& where, const Json& order,
                                              const Json& columns, int maxRows) {
    std::vector<Json> out;
    std::optional<std::string> cursor;
    int maxPageLimit = 500;
    for (;;) {
        const int pageLimit = (maxRows > 0)
            ? std::min(maxPageLimit, std::max(1, maxRows - static_cast<int>(out.size())))
            : maxPageLimit;
        Json params{{"kind", kind}, {"limit", pageLimit}};
        if (where.is_array() && !where.empty()) params["where"] = where;
        if (order.is_array() && !order.empty()) params["order"] = order;
        if (columns.is_array() && !columns.empty()) params["columns"] = columns;
        if (cursor) params["cursor"] = *cursor;

        auto reply = m_client.call("rows.list", std::move(params)).wait();
        if (!reply) {
            if (isTooLargeError(reply.error()) && pageLimit > 1) {
                maxPageLimit = std::max(1, pageLimit / 2);
                continue;
            }
            throw Refusal(mapClientError(reply.error()));
        }
        const Json parsed = Json::parse(payloadText(reply.value()), nullptr, false);
        if (!parsed.is_object() || !parsed.contains("rows") || !parsed["rows"].is_array()) {
            break;
        }
        for (const auto& row : parsed["rows"]) {
            out.push_back(row);
            if (maxRows > 0 && static_cast<int>(out.size()) >= maxRows) return out;
        }
        const auto nextIt = parsed.find("next");
        if (nextIt == parsed.end() || !nextIt->is_string() || nextIt->get_ref<const std::string&>().empty()) {
            break;
        }
        cursor = nextIt->get<std::string>();
    }
    return out;
}

Result<Reply> SchedulerStore::rowsWrite(const Json& body) {
    // SCH-LOCK-10: always attach a mutationId in both params and body so in-flight writes
    // replay idempotently across daemon reconnects/upgrades instead of failing outcome_unknown.
    Json payload = body;
    std::string mutationId;
    if (payload.is_object() && payload.contains("mutationId") && payload["mutationId"].is_string() &&
        !payload["mutationId"].get_ref<const std::string&>().empty()) {
        mutationId = payload["mutationId"].get<std::string>();
    } else {
        mutationId = transport::randomHex32();
        if (payload.is_object()) payload["mutationId"] = mutationId;
    }
    Json params{{"mutationId", mutationId}};
    return m_client.call("rows.write", std::move(params), bytesOf(payload.dump())).wait();
}

TriggerRegistrationRow SchedulerStore::requireOwnedRegistration(const std::string& userId, const std::string& id) {
    const auto loadOwnedById = [&](const std::string& fullId) -> TriggerRegistrationRow {
        try {
            const Json row = rowsGet("trigger_registration", fullId);
            if (row.is_object() && strField(row, "user_id") == userId) {
                return jsonToRegistration(row);
            }
        } catch (const Refusal& refusal) {
            if (!isTooLargeWireError(refusal.error)) throw;
            const Json row = rowsGet("trigger_registration", fullId, registrationColumnsWithoutCursor());
            if (row.is_object() && strField(row, "user_id") == userId) {
                TriggerRegistrationRow parsed = jsonToRegistration(row);
                parsed.cursor = std::nullopt;
                parsed.cursorUnavailable = true;
                return parsed;
            }
        }
        throw Refusal(WireError::make(ErrorCode::NotFound, "Trigger registration not found"));
    };

    if (!isShortId(id)) {
        return loadOwnedById(id);
    }

    // SCH-PERF-5: indexed prefix range lookup via SQL instead of full-table scan.
    if (const auto rows = sqlQueryRows(
            "SELECT id FROM trigger_registrations WHERE user_id = ? AND id >= ? AND id < ? LIMIT 2",
            Json::array({userId, id, nextHexPrefix(id)}))) {
        std::vector<std::string> matches;
        for (const auto& row : *rows) {
            const std::string matchedId = colStr(row, 0);
            if (matchedId.starts_with(id)) matches.push_back(matchedId);
        }
        if (matches.empty()) throw Refusal(WireError::make(ErrorCode::NotFound, "Trigger registration not found"));
        if (matches.size() > 1) throw Refusal(WireError::make(ErrorCode::Validation, "Ambiguous trigger registration id prefix"));
        return loadOwnedById(matches.front());
    }

    const auto all = rowsListAll("trigger_registration", Json::array(), Json::array({{{"column", "created_at"}, {"direction", "asc"}}}),
                                 Json::array({"id", "user_id"}));
    std::vector<std::string> matches;
    for (const auto& row : all) {
        if (strField(row, "user_id") == userId && strField(row, "id").starts_with(id)) {
            matches.push_back(strField(row, "id"));
        }
    }
    if (matches.empty()) throw Refusal(WireError::make(ErrorCode::NotFound, "Trigger registration not found"));
    if (matches.size() > 1) throw Refusal(WireError::make(ErrorCode::Validation, "Ambiguous trigger registration id prefix"));
    return loadOwnedById(matches.front());
}

bool SchedulerStore::appendRunEvent(const std::string& runId, const std::string& eventType, const Json& payload,
                                    const std::optional<std::string>& nodeId, const std::string& nowIso) {
    for (int attempt = 0; attempt < 3; ++attempt) {
        std::int64_t maxSeq = 0;
        // SCH-PERF-5: query MAX(seq) in SQL instead of downloading every run_event row.
        if (const auto rows = sqlQueryRows("SELECT COALESCE(MAX(seq), 0) FROM run_events WHERE run_id = ?",
                                           Json::array({runId}))) {
            if (!rows->empty()) maxSeq = colInt((*rows)[0], 0);
        } else {
            const auto existing = rowsListAll(
                "run_event",
                Json::array({{{"column", "run_id"}, {"op", "="}, {"value", runId}}}),
                Json::array(),
                Json::array({"id", "seq"}));
            for (const auto& row : existing) {
                maxSeq = std::max(maxSeq, intField(row, "seq"));
            }
        }
        const std::string stamp = nowIso.empty() ? triggers::isoFromMs(nowEpochMs()) : nowIso;
        Json values{
            {"id", transport::randomHex32()},
            {"run_id", runId},
            {"seq", maxSeq + 1},
            {"event_type", eventType},
            {"event_time", stamp},
            {"node_id", nodeId ? Json(*nodeId) : Json(nullptr)},
            {"payload", payload},
        };
        const Json body{{"ops", Json::array({{{"put", "run_event"}, {"values", std::move(values)}}})}};
        const auto res = rowsWrite(body);
        if (res) return true;
        if (res.error().code != Errc::Conflict) return false;
    }
    return false;
}

Json SchedulerStore::listByWorkflow(const std::string& userId, const std::string& workflowId, std::int64_t nowMs) {
    std::string resolvedWorkflowId = workflowId;
    if (isShortId(workflowId)) {
        if (const auto rows = sqlQueryRows(
                "SELECT id FROM nodetool_workflows WHERE user_id = ? AND id >= ? AND id < ? LIMIT 2",
                Json::array({userId, workflowId, nextHexPrefix(workflowId)}))) {
            std::vector<std::string> matches;
            for (const auto& row : *rows) {
                const std::string wid = colStr(row, 0);
                if (wid.starts_with(workflowId)) matches.push_back(wid);
            }
            if (matches.size() > 1) {
                throw Refusal(WireError::make(ErrorCode::Validation, "Ambiguous workflow id prefix"));
            }
            if (matches.size() == 1) resolvedWorkflowId = matches.front();
        } else {
            const auto wfs = rowsListAll("workflow", Json::array(), Json::array(), Json::array({"id"}));
            std::vector<std::string> matches;
            for (const auto& wf : wfs) {
                const std::string wid = strField(wf, "id");
                if (wid.starts_with(workflowId)) matches.push_back(wid);
            }
            if (matches.size() > 1) {
                throw Refusal(WireError::make(ErrorCode::Validation, "Ambiguous workflow id prefix"));
            }
            if (matches.size() == 1) resolvedWorkflowId = matches.front();
        }
    }

    const auto rows = rowsListAll(
        "trigger_registration",
        Json::array({{{"column", "workflow_id"}, {"op", "="}, {"value", resolvedWorkflowId}}}),
        Json::array({{{"column", "created_at"}, {"direction", "asc"}}}));
    Json arr = Json::array();
    for (const auto& row : rows) {
        const TriggerRegistrationRow reg = jsonToRegistration(row);
        if (reg.userId == userId) {
            arr.push_back(toEditorRegistrationJson(reg, nowMs, m_tzCache));
        }
    }
    return Json{{"triggers", std::move(arr)}};
}

Json SchedulerStore::listRunning(const std::string& userId) {
    // SCH-PERF-5 & ASTRA-R4-CORE-2: filter server-side via SQL and omit cursor/config_json
    // so oversized cursors never prevent listing running triggers.
    if (const auto rows = sqlQueryRows(
            std::string("SELECT ") + kSelectRunningRegistrationCols +
                " FROM trigger_registrations WHERE user_id = ? AND (enabled = 1 OR disabled_reason IS NOT NULL) "
                "ORDER BY created_at ASC, id ASC",
            Json::array({userId}))) {
        Json arr = Json::array();
        for (const auto& row : *rows) {
            arr.push_back(toRunningRegistrationJson(sqlRowToRegistration(row)));
        }
        return Json{{"triggers", std::move(arr)}};
    }

    const auto rows = rowsListAll(
        "trigger_registration",
        Json::array({{{"column", "user_id"}, {"op", "="}, {"value", userId}}}),
        Json::array({{{"column", "created_at"}, {"direction", "asc"}}}),
        settlementRegistrationColumns());
    Json arr = Json::array();
    for (const auto& row : rows) {
        const TriggerRegistrationRow reg = jsonToRegistration(row);
        if (reg.userId == userId && (reg.enabled || reg.disabledReason.has_value())) {
            arr.push_back(toRunningRegistrationJson(reg));
        }
    }
    return Json{{"triggers", std::move(arr)}};
}

Json SchedulerStore::startTrigger(const std::string& userId, const std::string& id, std::int64_t nowMs) {
    for (int attempt = 0; attempt < 3; ++attempt) {
        TriggerRegistrationRow reg = requireOwnedRegistration(userId, id);
        const bool wasEnabled = reg.enabled;
        const auto cron = triggers::scheduleCronSettings(reg.toTimingInput());
        if (cron) {
            if (const auto err = triggers::cronScheduleError(cron->expr, cron->timezone, m_tzCache)) {
                throw Refusal(WireError::make(ErrorCode::Validation, *err));
            }
        } else if (reg.kind == triggers::kScheduleKind) {
            if (const auto err = triggers::intervalScheduleError(reg.configJson)) {
                throw Refusal(WireError::make(ErrorCode::Validation, *err));
            }
        }

        reg.enabled = true;
        reg.disabledReason = std::nullopt;
        reg.consecutiveFailures = 0;
        if (!wasEnabled) {
            anchorCronCursor(reg, nowMs);
        }
        const std::string stamp = triggers::isoFromMs(nowMs);

        Json set{
            {"enabled", 1},
            {"disabled_reason", nullptr},
            {"consecutive_failures", 0},
            {"cursor", reg.cursor ? Json(*reg.cursor) : Json(nullptr)},
        };
        Json events = Json::array({{
            {"kind", "workflow"},
            {"id", reg.workflowId},
            {"change", "updated"},
            {"revision", {{"updatedAt", stamp}}},
        }});
        Json body{
            {"ops", Json::array({{
                {"patch", "trigger_registration"},
                {"id", reg.id},
                {"expect", {{"updated_at", reg.updatedAt}}},
                {"set", std::move(set)},
                {"columns", Json::array({"id", "updated_at"})},
            }})},
            {"events", std::move(events)},
        };
        const auto res = rowsWrite(body);
        if (res) {
            if (!wasEnabled) {
                (void)appendRunEvent(reg.workflowId, "TriggerRegistered",
                                     Json{{"registration_id", reg.id}, {"workflow_id", reg.workflowId}, {"kind", reg.kind}},
                                     reg.nodeId, stamp);
            }
            return toRunningRegistrationJson(reg);
        }
        if (res.error().code != Errc::Conflict) {
            throw Refusal(mapClientError(res.error()));
        }
    }
    throw Refusal(WireError::make(ErrorCode::Conflict, "Concurrent modification while starting trigger"));
}

Json SchedulerStore::stopTrigger(const std::string& userId, const std::string& id, std::int64_t nowMs) {
    for (int attempt = 0; attempt < 3; ++attempt) {
        TriggerRegistrationRow reg = requireOwnedRegistration(userId, id);
        reg.enabled = false;
        reg.disabledReason = std::nullopt;
        const std::string stamp = triggers::isoFromMs(nowMs);
        Json body{
            {"ops", Json::array({{
                {"patch", "trigger_registration"},
                {"id", reg.id},
                {"expect", {{"updated_at", reg.updatedAt}}},
                {"set", {{"enabled", 0}, {"disabled_reason", nullptr}}},
                {"columns", Json::array({"id", "updated_at"})},
            }})},
            {"events", Json::array({{
                {"kind", "workflow"},
                {"id", reg.workflowId},
                {"change", "updated"},
                {"revision", {{"updatedAt", stamp}}},
            }})},
        };
        const auto res = rowsWrite(body);
        if (res) return toRunningRegistrationJson(reg);
        if (res.error().code != Errc::Conflict) throw Refusal(mapClientError(res.error()));
    }
    throw Refusal(WireError::make(ErrorCode::Conflict, "Concurrent modification while stopping trigger"));
}

FireInputResult SchedulerStore::prepareManualFire(const std::string& userId, const std::string& registrationId, const Json& payload,
                                                  const std::optional<std::string>& idempotencyKey, std::int64_t nowMs) {
    TriggerRegistrationRow reg = requireOwnedRegistration(userId, registrationId);
    if (!reg.enabled) {
        throw Refusal(WireError::make(ErrorCode::Validation, "Trigger is not active — activate it before firing"));
    }

    const std::string inputId = idempotencyKey.has_value()
        ? ("manual:" + reg.id + ":" + *idempotencyKey)
        : transport::randomHex32();

    const auto existing = rowsListAll(
        "trigger_input",
        Json::array({{{"column", "input_id"}, {"op", "="}, {"value", inputId}}}),
        Json::array(),
        nullptr,
        1);
    if (!existing.empty()) {
        if (intField(existing.front(), "processed") != 0) {
            throw Refusal(WireError::make(ErrorCode::Conflict, "This idempotency key was already fired"));
        }
        return FireInputResult{inputId, std::move(reg)};
    }

    const std::string stamp = triggers::isoFromMs(nowMs);
    Json values{
        {"id", transport::randomHex32()},
        {"input_id", inputId},
        {"run_id", reg.workflowId},
        {"node_id", reg.nodeId},
        {"payload_json", payload.is_null() ? Json::object() : payload},
        {"processed", 0},
        {"processed_at", nullptr},
        {"cursor", nullptr},
        {"created_at", stamp},
        {"updated_at", stamp},
    };
    const auto res = rowsWrite(Json{{"ops", Json::array({{{"put", "trigger_input"}, {"values", std::move(values)}}})}});
    if (!res) {
        // Re-check for race on unique input_id.
        const auto raced = rowsListAll(
            "trigger_input",
            Json::array({{{"column", "input_id"}, {"op", "="}, {"value", inputId}}}),
            Json::array(),
            nullptr,
            1);
        if (!raced.empty()) {
            if (intField(raced.front(), "processed") != 0) {
                throw Refusal(WireError::make(ErrorCode::Conflict, "This idempotency key was already fired"));
            }
            return FireInputResult{inputId, std::move(reg)};
        }
        throw Refusal(mapClientError(res.error()));
    }
    return FireInputResult{inputId, std::move(reg)};
}

CancelJobResult SchedulerStore::cancelJob(const std::string& userId, const std::string& id, std::int64_t nowMs) {
    const Json cols = Json::array({"id", "user_id", "project_id", "workflow_id", "status", "started_at", "finished_at", "updated_at"});
    auto findJob = [&]() -> Json {
        if (!isShortId(id)) {
            const Json row = rowsGet("job", id, cols);
            if (row.is_object() && strField(row, "user_id") == userId) return row;
            throw Refusal(WireError::make(ErrorCode::NotFound, "Job not found"));
        }
        if (const auto rows = sqlQueryRows(
                "SELECT id FROM nodetool_jobs WHERE user_id = ? AND id >= ? AND id < ? LIMIT 2",
                Json::array({userId, id, nextHexPrefix(id)}))) {
            std::vector<std::string> matches;
            for (const auto& row : *rows) {
                const std::string matchedId = colStr(row, 0);
                if (matchedId.starts_with(id)) matches.push_back(matchedId);
            }
            if (matches.empty()) throw Refusal(WireError::make(ErrorCode::NotFound, "Job not found"));
            if (matches.size() > 1) throw Refusal(WireError::make(ErrorCode::Validation, "Ambiguous job id prefix"));
            const Json fullRow = rowsGet("job", matches.front(), cols);
            if (fullRow.is_object() && strField(fullRow, "user_id") == userId) return fullRow;
            throw Refusal(WireError::make(ErrorCode::NotFound, "Job not found"));
        }
        const auto all = rowsListAll("job", Json::array(), Json::array(), cols);
        std::vector<Json> matches;
        for (const auto& row : all) {
            if (strField(row, "user_id") == userId && strField(row, "id").starts_with(id)) {
                matches.push_back(row);
            }
        }
        if (matches.empty()) throw Refusal(WireError::make(ErrorCode::NotFound, "Job not found"));
        if (matches.size() > 1) throw Refusal(WireError::make(ErrorCode::Validation, "Ambiguous job id prefix"));
        return matches.front();
    };

    for (int attempt = 0; attempt < 3; ++attempt) {
        Json current = findJob();
        const std::string jobId = strField(current, "id");
        const std::string projectId = strField(current, "project_id");
        const std::string status = strField(current, "status");
        if (status == "completed" || status == "failed" || status == "cancelled") {
            return CancelJobResult{false, jobId, projectId, toBackgroundJobJson(current)};
        }
        const std::string stamp = triggers::isoFromMs(nowMs);
        Json body{
            {"ops", Json::array({{
                {"patch", "job"},
                {"id", jobId},
                {"expect", {{"updated_at", strField(current, "updated_at")}}},
                {"set", {{"status", "cancelled"}, {"finished_at", stamp}}},
                {"columns", Json::array({"id", "updated_at"})},
            }})},
            {"events", Json::array({{
                {"kind", "job"},
                {"id", jobId},
                {"projectId", answeredProject(userId, projectId)},
                {"change", "updated"},
                {"revision", {{"updatedAt", stamp}}},
            }})},
        };
        const auto res = rowsWrite(body);
        if (res) {
            current["status"] = "cancelled";
            current["finished_at"] = stamp;
            return CancelJobResult{true, jobId, projectId, toBackgroundJobJson(current)};
        }
        if (res.error().code != Errc::Conflict) throw Refusal(mapClientError(res.error()));
    }
    throw Refusal(WireError::make(ErrorCode::Conflict, "Concurrent modification while cancelling job"));
}

std::optional<TriggerRegistrationRow> SchedulerStore::getRegistration(const std::string& id) {
    try {
        const Json row = rowsGet("trigger_registration", id);
        if (!row.is_object()) return std::nullopt;
        return jsonToRegistration(row);
    } catch (...) {
        return std::nullopt;
    }
}

std::optional<TriggerRegistrationRow> SchedulerStore::getRegistrationForSettlement(const std::string& id) {
    try {
        const Json row = rowsGet("trigger_registration", id, settlementRegistrationColumns());
        if (!row.is_object()) return std::nullopt;
        TriggerRegistrationRow parsed = jsonToRegistration(row);
        parsed.cursor = std::nullopt;
        parsed.cursorUnavailable = true;
        return parsed;
    } catch (...) {
        return std::nullopt;
    }
}

std::vector<TriggerRegistrationRow> SchedulerStore::listEnabledByKind(const std::string& kind) {
    std::vector<TriggerRegistrationRow> out;
    try {
        const Json where = Json::array({{{"column", "kind"}, {"op", "="}, {"value", kind}},
                                        {{"column", "enabled"}, {"op", "="}, {"value", 1}}});
        const Json order = Json::array({{{"column", "created_at"}, {"direction", "asc"}}});
        std::optional<std::string> cursor;
        int maxPageLimit = 500;
        for (;;) {
            Json params{{"kind", "trigger_registration"}, {"limit", maxPageLimit}, {"where", where}, {"order", order}};
            if (cursor) params["cursor"] = *cursor;
            auto reply = m_client.call("rows.list", std::move(params)).wait();
            bool omittedCursor = false;
            if (!reply) {
                if (isTooLargeError(reply.error())) {
                    if (maxPageLimit > 1) {
                        maxPageLimit = std::max(1, maxPageLimit / 2);
                        continue;
                    }
                    Json fallbackParams{{"kind", "trigger_registration"},
                                        {"limit", 1},
                                        {"where", where},
                                        {"order", order},
                                        {"columns", registrationColumnsWithoutCursor()}};
                    if (cursor) fallbackParams["cursor"] = *cursor;
                    reply = m_client.call("rows.list", std::move(fallbackParams)).wait();
                    if (!reply) return out;
                    omittedCursor = true;
                } else {
                    return {};
                }
            }
            const Json parsed = Json::parse(payloadText(reply.value()), nullptr, false);
            if (!parsed.is_object() || !parsed.contains("rows") || !parsed["rows"].is_array()) break;
            for (const auto& row : parsed["rows"]) {
                TriggerRegistrationRow reg = jsonToRegistration(row);
                if (omittedCursor) {
                    reg.cursor = std::nullopt;
                    reg.cursorUnavailable = true;
                }
                out.push_back(std::move(reg));
            }
            const auto nextIt = parsed.find("next");
            if (nextIt == parsed.end() || !nextIt->is_string() || nextIt->get_ref<const std::string&>().empty()) break;
            cursor = nextIt->get<std::string>();
        }
    } catch (...) {
        return {};
    }
    return out;
}

std::vector<TriggerRegistrationRow> SchedulerStore::listAllEnabled() {
    std::vector<TriggerRegistrationRow> out;
    try {
        const Json where = Json::array({{{"column", "enabled"}, {"op", "="}, {"value", 1}}});
        const Json order = Json::array({{{"column", "created_at"}, {"direction", "asc"}}});
        std::optional<std::string> cursor;
        int maxPageLimit = 500;
        for (;;) {
            Json params{{"kind", "trigger_registration"}, {"limit", maxPageLimit}, {"where", where}, {"order", order}};
            if (cursor) params["cursor"] = *cursor;
            auto reply = m_client.call("rows.list", std::move(params)).wait();
            bool omittedCursor = false;
            if (!reply) {
                if (isTooLargeError(reply.error())) {
                    if (maxPageLimit > 1) {
                        maxPageLimit = std::max(1, maxPageLimit / 2);
                        continue;
                    }
                    Json fallbackParams{{"kind", "trigger_registration"},
                                        {"limit", 1},
                                        {"where", where},
                                        {"order", order},
                                        {"columns", registrationColumnsWithoutCursor()}};
                    if (cursor) fallbackParams["cursor"] = *cursor;
                    reply = m_client.call("rows.list", std::move(fallbackParams)).wait();
                    if (!reply) return out;
                    omittedCursor = true;
                } else {
                    return {};
                }
            }
            const Json parsed = Json::parse(payloadText(reply.value()), nullptr, false);
            if (!parsed.is_object() || !parsed.contains("rows") || !parsed["rows"].is_array()) break;
            for (const auto& row : parsed["rows"]) {
                TriggerRegistrationRow reg = jsonToRegistration(row);
                if (omittedCursor) {
                    reg.cursor = std::nullopt;
                    reg.cursorUnavailable = true;
                }
                out.push_back(std::move(reg));
            }
            const auto nextIt = parsed.find("next");
            if (nextIt == parsed.end() || !nextIt->is_string() || nextIt->get_ref<const std::string&>().empty()) break;
            cursor = nextIt->get<std::string>();
        }
    } catch (...) {
        return {};
    }
    return out;
}

Result<std::vector<TriggerRegistrationRow>> SchedulerStore::listAllOwnersEnabledSql(const std::optional<std::string>& kindFilter) {
    // ASTRA-R3-CORE-4 & ASTRA-R4-CORE-2: keyset-paginate over (created_at, id), adapt page size
    // on TooLarge, explicitly mark omitted cursors (`cursorUnavailable = true`), and reject
    // non-advancing pages so oversized registration sets or cursors never halt scheduling.
    std::vector<TriggerRegistrationRow> out;
    bool hasCursor = false;
    std::string lastCreatedAt;
    std::string lastId;
    int pageSize = 256;

    const auto advanceCursor = [&](const std::string& nextCreatedAt, const std::string& nextId) -> bool {
        if (hasCursor &&
            (nextCreatedAt < lastCreatedAt || (nextCreatedAt == lastCreatedAt && nextId <= lastId))) {
            return false;
        }
        lastCreatedAt = nextCreatedAt;
        lastId = nextId;
        hasCursor = true;
        return true;
    };

    const auto buildQuery = [&](const char* cols, int limit) -> std::pair<std::string, Json> {
        std::string sql = std::string("SELECT ") + cols + " FROM trigger_registrations WHERE enabled = 1";
        Json params = Json::array();
        if (kindFilter) {
            sql += " AND kind = ?";
            params.push_back(*kindFilter);
        }
        if (hasCursor) {
            sql += " AND (created_at > ? OR (created_at = ? AND id > ?))";
            params.push_back(lastCreatedAt);
            params.push_back(lastCreatedAt);
            params.push_back(lastId);
        }
        sql += " ORDER BY created_at ASC, id ASC LIMIT ?";
        params.push_back(limit);
        return {std::move(sql), std::move(params)};
    };

    for (;;) {
        const auto [sql, params] = buildQuery(kSelectRegistrationCols, pageSize);
        auto res = sqlQueryRowsResult(sql, params);
        if (!res) {
            if (isTooLargeError(res.error())) {
                if (pageSize > 1) {
                    pageSize = std::max(1, pageSize / 2);
                    continue;
                }
                // Even a single row exceeded maxPayloadBytes (e.g. a gigantic persisted cursor).
                // Load that row without its cursor and mark `cursorUnavailable = true` so callers
                // never misinterpret an omitted cursor as absent while run accounting still works.
                const auto [noCurSql, noCurParams] = buildQuery(kSelectRegistrationColsWithoutCursor, 1);
                auto noCurRes = sqlQueryRowsResult(noCurSql, noCurParams);
                if (noCurRes) {
                    if (noCurRes.value().empty()) break;
                    auto row = sqlRowToRegistration(noCurRes.value()[0]);
                    row.cursor = std::nullopt;
                    row.cursorUnavailable = true;
                    if (!advanceCursor(row.createdAt, row.id)) {
                        return Error{Errc::Internal, "non-advancing keyset pagination cursor for enabled registrations", {}};
                    }
                    out.push_back(std::move(row));
                    continue;
                }
                if (isTooLargeError(noCurRes.error())) {
                    // Advance past a single unreadable row so every other owner keeps running.
                    const auto [keySql, keyParams] = buildQuery("created_at, id", 1);
                    auto keyRes = sqlQueryRowsResult(keySql, keyParams);
                    if (!keyRes) return keyRes.error();
                    if (keyRes.value().empty()) break;
                    if (!advanceCursor(colStr(keyRes.value()[0], 0), colStr(keyRes.value()[0], 1))) {
                        return Error{Errc::Internal, "non-advancing keyset pagination cursor for enabled registrations", {}};
                    }
                    continue;
                }
                return noCurRes.error();
            }
            return res.error();
        }
        const auto& rows = res.value();
        if (rows.empty()) break;
        out.reserve(out.size() + rows.size());
        for (const auto& row : rows) {
            out.push_back(sqlRowToRegistration(row));
        }
        if (!advanceCursor(out.back().createdAt, out.back().id)) {
            return Error{Errc::Internal, "non-advancing keyset pagination cursor for enabled registrations", {}};
        }
        if (static_cast<int>(rows.size()) < pageSize) break;
        if (pageSize < 64) {
            pageSize = std::min(64, pageSize * 2);
        }
    }
    return out;
}

Result<bool> SchedulerStore::hasEnabledTriggers() {
    try {
        const auto rows = rowsListAll(
            "trigger_registration",
            Json::array({{{"column", "enabled"}, {"op", "="}, {"value", 1}}}),
            Json::array(),
            Json::array({"id"}),
            1);
        return !rows.empty();
    } catch (const Refusal& refusal) {
        return Error{Errc::Internal, refusal.error.message, {}};
    } catch (const std::exception& ex) {
        return Error{Errc::Internal, ex.what(), {}};
    } catch (...) {
        return Error{Errc::Internal, "failed to query enabled triggers", {}};
    }
}

Result<bool> SchedulerStore::hasAnyOwnerEnabledTriggers() {
    // ASTRA-R4-CORE-1: bounded O(1) existence probe across all owners (~5 byte response)
    // so large owner counts can never fail with TooLarge and prevent startup sweeps.
    auto sqlRes = sqlQueryRowsResult(
        "SELECT 1 FROM trigger_registrations WHERE enabled = 1 LIMIT 1");
    if (sqlRes) {
        return !sqlRes.value().empty();
    }
    if (sqlRes.error().code != Errc::Unsupported) {
        return sqlRes.error();
    }
    return hasEnabledTriggers();
}

Result<std::vector<std::string>> SchedulerStore::listActiveTriggerOwners() {
    // ASTRA-R4-CORE-1 & ASTRA-R4-CORE-8: keyset-paginate distinct non-empty owners and shrink
    // page size on TooLarge so large owner sets never fail with an unbounded single-query reply.
    std::vector<std::string> out;
    bool hasCursor = false;
    std::string lastUserId;
    int pageSize = 256;
    bool sqlUnsupported = false;

    for (;;) {
        std::string sql =
            "SELECT DISTINCT user_id FROM trigger_registrations WHERE enabled = 1 AND user_id != ''";
        Json params = Json::array();
        if (hasCursor) {
            sql += " AND user_id > ?";
            params.push_back(lastUserId);
        }
        sql += " ORDER BY user_id ASC LIMIT ?";
        params.push_back(pageSize);

        auto sqlRes = sqlQueryRowsResult(sql, params);
        if (!sqlRes) {
            if (isTooLargeError(sqlRes.error()) && pageSize > 1) {
                pageSize = std::max(1, pageSize / 2);
                continue;
            }
            if (sqlRes.error().code == Errc::Unsupported && !hasCursor) {
                sqlUnsupported = true;
                break;
            }
            return sqlRes.error();
        }
        const auto& rows = sqlRes.value();
        if (rows.empty()) return out;
        const std::string pageLastUserId = colStr(rows.back(), 0);
        if (hasCursor && pageLastUserId <= lastUserId) {
            return Error{Errc::Internal, "non-advancing keyset pagination cursor for active trigger owners", {}};
        }
        out.reserve(out.size() + rows.size());
        for (const auto& row : rows) {
            const std::string uid = colStr(row, 0);
            if (!uid.empty()) out.push_back(uid);
        }
        lastUserId = pageLastUserId;
        hasCursor = true;
        if (static_cast<int>(rows.size()) < pageSize) return out;
    }

    if (!sqlUnsupported) return out;
    try {
        const auto rows = rowsListAll(
            "trigger_registration",
            Json::array({{{"column", "enabled"}, {"op", "="}, {"value", 1}}}),
            Json::array({{{"column", "created_at"}, {"direction", "asc"}}}),
            Json::array({"user_id"}));
        for (const auto& row : rows) {
            const std::string uid = strField(row, "user_id");
            if (!uid.empty() && std::find(out.begin(), out.end(), uid) == out.end()) {
                out.push_back(uid);
            }
        }
        return out;
    } catch (const Refusal& refusal) {
        return Error{Errc::Internal, refusal.error.message, {}};
    } catch (const std::exception& ex) {
        return Error{Errc::Internal, ex.what(), {}};
    } catch (...) {
        return Error{Errc::Internal, "failed to list active trigger owners", {}};
    }
}

Result<std::vector<InterruptedJobRow>> SchedulerStore::listInterruptedSchedulerJobs() {
    try {
        Json req{
            {"sql", "SELECT id, user_id, worker_id, status FROM nodetool_jobs "
                    "WHERE status IN ('scheduled', 'running') AND worker_id LIKE 'scheduler:%'"},
            {"params", Json::array()},
        };
        auto reply = m_client.call("sql.query", std::move(req)).wait();
        if (!reply) {
            return reply.error();
        }
        const std::string body = payloadText(reply.value());
        std::vector<InterruptedJobRow> out;
        if (body.empty()) return out;
        const Json parsed = Json::parse(body, nullptr, false);
        if (parsed.is_discarded() || !parsed.is_array()) {
            return Error{Errc::Internal, "malformed sql.query response while listing interrupted scheduler jobs", {}};
        }
        for (const auto& row : parsed) {
            if (!row.is_array() || row.size() < 4) continue;
            if (!row[0].is_string() || !row[1].is_string() || !row[2].is_string() || !row[3].is_string()) continue;
            out.push_back(InterruptedJobRow{
                row[0].get<std::string>(),
                row[1].get<std::string>(),
                row[2].get<std::string>(),
                row[3].get<std::string>(),
            });
        }
        return out;
    } catch (const std::exception& ex) {
        return Error{Errc::Internal, std::string("failed to list interrupted scheduler jobs: ") + ex.what(), {}};
    } catch (...) {
        return Error{Errc::Internal, "failed to list interrupted scheduler jobs", {}};
    }
}

DeliverInputResult SchedulerStore::deliverTriggerInput(const std::string& workflowId, const std::string& nodeId,
                                                       const std::string& inputId, const Json& payload, std::int64_t nowMs) {
    try {
        const auto existing = rowsListAll(
            "trigger_input",
            Json::array({{{"column", "input_id"}, {"op", "="}, {"value", inputId}}}),
            Json::array(),
            Json::array({"id"}),
            1);
        if (!existing.empty()) return DeliverInputResult{DeliverInputStatus::Duplicate, std::nullopt};

        const std::string stamp = triggers::isoFromMs(nowMs);
        Json values{
            {"id", transport::randomHex32()},
            {"input_id", inputId},
            {"run_id", workflowId},
            {"node_id", nodeId},
            {"payload_json", payload.is_null() ? Json::object() : payload},
            {"processed", 0},
            {"processed_at", nullptr},
            {"cursor", nullptr},
            {"created_at", stamp},
            {"updated_at", stamp},
        };
        const auto res = rowsWrite(Json{{"ops", Json::array({{{"put", "trigger_input"}, {"values", std::move(values)}}})}});
        if (res) return DeliverInputResult{DeliverInputStatus::Inserted, std::nullopt};

        // Re-check for a concurrent race on unique input_id.
        const auto raced = rowsListAll(
            "trigger_input",
            Json::array({{{"column", "input_id"}, {"op", "="}, {"value", inputId}}}),
            Json::array(),
            Json::array({"id"}),
            1);
        if (!raced.empty()) return DeliverInputResult{DeliverInputStatus::Duplicate, std::nullopt};
        return DeliverInputResult{DeliverInputStatus::Failed, res.error().message};
    } catch (const std::exception& ex) {
        return DeliverInputResult{DeliverInputStatus::Failed, std::string(ex.what())};
    } catch (...) {
        return DeliverInputResult{DeliverInputStatus::Failed, std::string("failed to persist trigger input")};
    }
}

std::vector<DeliverInputResult> SchedulerStore::deliverTriggerInputsBatch(
    const std::string& workflowId, const std::string& nodeId,
    const std::vector<BatchDeliverInputItem>& items, std::int64_t nowMs) {
    std::vector<DeliverInputResult> results;
    results.reserve(items.size());
    if (items.empty()) return results;

    // SCH-PERF-3: batch trigger_input puts (up to 100 per rows.write, well under kMaxOps=256)
    // to collapse O(N) IPCs/fsyncs during file-watch bursts to O(N/100).
    constexpr std::size_t kChunkSize = 100;
    const std::string stamp = triggers::isoFromMs(nowMs);
    for (std::size_t offset = 0; offset < items.size(); offset += kChunkSize) {
        const std::size_t end = std::min(items.size(), offset + kChunkSize);
        Json ops = Json::array();
        for (std::size_t i = offset; i < end; ++i) {
            Json values{
                {"id", transport::randomHex32()},
                {"input_id", items[i].inputId},
                {"run_id", workflowId},
                {"node_id", nodeId},
                {"payload_json", items[i].payload.is_null() ? Json::object() : items[i].payload},
                {"processed", 0},
                {"processed_at", nullptr},
                {"cursor", nullptr},
                {"created_at", stamp},
                {"updated_at", stamp},
            };
            ops.push_back(Json{{"put", "trigger_input"}, {"values", std::move(values)}});
        }
        const auto res = rowsWrite(Json{{"ops", std::move(ops)}});
        if (res) {
            for (std::size_t i = offset; i < end; ++i) {
                results.push_back(DeliverInputResult{DeliverInputStatus::Inserted, std::nullopt});
            }
            continue;
        }
        // On conflict (e.g. a duplicate input_id inside the chunk), resolve each item individually
        // so duplicates report Duplicate while genuinely new items still persist.
        if (res.error().code == Errc::Conflict) {
            for (std::size_t i = offset; i < end; ++i) {
                results.push_back(deliverTriggerInput(workflowId, nodeId, items[i].inputId, items[i].payload, nowMs));
            }
            continue;
        }
        for (std::size_t i = offset; i < end; ++i) {
            results.push_back(DeliverInputResult{DeliverInputStatus::Failed, res.error().message});
        }
    }
    return results;
}

std::vector<TriggerInputRow> SchedulerStore::findUnprocessedInputs(const std::string& workflowId, const std::string& nodeId, int limit) {
    std::vector<TriggerInputRow> out;
    try {
        const auto rows = rowsListAll(
            "trigger_input",
            Json::array({{{"column", "run_id"}, {"op", "="}, {"value", workflowId}},
                         {{"column", "node_id"}, {"op", "="}, {"value", nodeId}},
                         {{"column", "processed"}, {"op", "="}, {"value", 0}}}),
            Json::array({{{"column", "created_at"}, {"direction", "asc"}}}),
            nullptr,
            limit);
        out.reserve(rows.size());
        for (const auto& row : rows) out.push_back(jsonToInput(row));
    } catch (...) {
        return {};
    }
    return out;
}

Result<std::vector<std::pair<std::string, std::string>>> SchedulerStore::listEnabledTriggerKeysWithUnprocessedInputs() {
    // ASTRA-R3-CORE-3 & ASTRA-R4-CORE-8: identify only non-empty keys of enabled registrations
    // that actually have unprocessed inputs, advancing the keyset cursor from the last raw SQL
    // row and rejecting non-advancing pages so malformed rows can never cause an infinite loop.
    std::vector<std::pair<std::string, std::string>> out;
    bool hasCursor = false;
    std::string lastRunId;
    std::string lastNodeId;
    int pageSize = 512;

    for (;;) {
        std::string sql =
            "SELECT DISTINCT ti.run_id, ti.node_id "
            "FROM trigger_inputs ti "
            "INNER JOIN trigger_registrations tr "
            "  ON tr.workflow_id = ti.run_id AND tr.node_id = ti.node_id "
            "WHERE ti.processed = 0 AND tr.enabled = 1 AND ti.run_id != '' AND ti.node_id != ''";
        Json params = Json::array();
        if (hasCursor) {
            sql += " AND (ti.run_id > ? OR (ti.run_id = ? AND ti.node_id > ?))";
            params.push_back(lastRunId);
            params.push_back(lastRunId);
            params.push_back(lastNodeId);
        }
        sql += " ORDER BY ti.run_id ASC, ti.node_id ASC LIMIT ?";
        params.push_back(pageSize);

        auto res = sqlQueryRowsResult(sql, params);
        if (!res) {
            if (isTooLargeError(res.error()) && pageSize > 1) {
                pageSize = std::max(1, pageSize / 2);
                continue;
            }
            return res.error();
        }
        const auto& rows = res.value();
        if (rows.empty()) break;
        const std::string pageLastRunId = colStr(rows.back(), 0);
        const std::string pageLastNodeId = colStr(rows.back(), 1);
        if (hasCursor &&
            (pageLastRunId < lastRunId || (pageLastRunId == lastRunId && pageLastNodeId <= lastNodeId))) {
            return Error{Errc::Internal, "non-advancing keyset pagination cursor for unprocessed trigger keys", {}};
        }
        out.reserve(out.size() + rows.size());
        for (const auto& row : rows) {
            std::string runId = colStr(row, 0);
            std::string nodeId = colStr(row, 1);
            if (!runId.empty() && !nodeId.empty()) {
                out.emplace_back(std::move(runId), std::move(nodeId));
            }
        }
        lastRunId = pageLastRunId;
        lastNodeId = pageLastNodeId;
        hasCursor = true;
        if (static_cast<int>(rows.size()) < pageSize) break;
    }
    return out;
}

Result<std::vector<TriggerInputRow>> SchedulerStore::findUnprocessedInputsForKeys(
    const std::vector<std::pair<std::string, std::string>>& keys, int perKeyLimit) {
    // ASTRA-R3-CORE-3 & ASTRA-R4-CORE-7: fetch up to `perKeyLimit` oldest unprocessed inputs
    // per eligible (run_id, node_id) using ROW_NUMBER() partitioning. Splits chunks or shrinks
    // perKeyLimit on TooLarge; when a single oldest input exceeds maxPayloadBytes, uses a
    // bounded per-key keyset walk returning metadata-only rows (`payloadTooLarge = true`) for
    // oversized payloads so the scheduler explicitly fails/resolves them while younger valid
    // inputs for the same trigger still dispatch in the same sweep.
    std::vector<TriggerInputRow> out;
    if (keys.empty()) return out;
    const int basePerKey = std::max(1, perKeyLimit);

    std::size_t idx = 0;
    std::size_t chunkSize = std::min<std::size_t>(keys.size(), 32U);
    int curPerKey = basePerKey;

    while (idx < keys.size()) {
        const std::size_t count = std::min(chunkSize, keys.size() - idx);
        std::string sql =
            "SELECT id, input_id, run_id, node_id, payload_json, processed, processed_at, cursor, created_at, updated_at "
            "FROM ("
            "  SELECT id, input_id, run_id, node_id, payload_json, processed, processed_at, cursor, created_at, updated_at, "
            "         ROW_NUMBER() OVER (PARTITION BY run_id, node_id ORDER BY created_at ASC, id ASC) AS rn "
            "  FROM trigger_inputs "
            "  WHERE processed = 0 AND (";
        Json params = Json::array();
        for (std::size_t i = 0; i < count; ++i) {
            if (i > 0) sql += " OR ";
            sql += "(run_id = ? AND node_id = ?)";
            params.push_back(keys[idx + i].first);
            params.push_back(keys[idx + i].second);
        }
        sql += ")) WHERE rn <= ? ORDER BY created_at ASC, id ASC";
        params.push_back(curPerKey);

        auto res = sqlQueryRowsResult(sql, params);
        if (!res) {
            if (isTooLargeError(res.error())) {
                if (count > 1) {
                    chunkSize = std::max<std::size_t>(1U, count / 2U);
                    continue;
                }
                if (curPerKey > 1) {
                    curPerKey = std::max(1, curPerKey / 2);
                    continue;
                }
                // A single row for keys[idx] exceeded maxPayloadBytes: walk this key one row at a
                // time with a keyset cursor, returning metadata-only rows for oversized payloads
                // and full rows for younger valid payloads up to basePerKey.
                bool hasRowCursor = false;
                std::string lastCreatedAt;
                std::string lastId;
                const auto advanceRowCursor = [&](const std::string& nextCreatedAt, const std::string& nextId) -> bool {
                    if (hasRowCursor &&
                        (nextCreatedAt < lastCreatedAt || (nextCreatedAt == lastCreatedAt && nextId <= lastId))) {
                        return false;
                    }
                    lastCreatedAt = nextCreatedAt;
                    lastId = nextId;
                    hasRowCursor = true;
                    return true;
                };
                const auto buildSingleKeySql = [&](const char* cols) -> std::pair<std::string, Json> {
                    std::string q = std::string("SELECT ") + cols +
                                    " FROM trigger_inputs WHERE processed = 0 AND run_id = ? AND node_id = ?";
                    Json p = Json::array({keys[idx].first, keys[idx].second});
                    if (hasRowCursor) {
                        q += " AND (created_at > ? OR (created_at = ? AND id > ?))";
                        p.push_back(lastCreatedAt);
                        p.push_back(lastCreatedAt);
                        p.push_back(lastId);
                    }
                    q += " ORDER BY created_at ASC, id ASC LIMIT 1";
                    return {std::move(q), std::move(p)};
                };

                for (int fetched = 0; fetched < basePerKey; ++fetched) {
                    const auto [fullSql, fullParams] = buildSingleKeySql(
                        "id, input_id, run_id, node_id, payload_json, processed, processed_at, cursor, created_at, updated_at");
                    auto oneRes = sqlQueryRowsResult(fullSql, fullParams);
                    if (oneRes) {
                        if (oneRes.value().empty()) break;
                        TriggerInputRow row = sqlRowToInput(oneRes.value()[0]);
                        if (!advanceRowCursor(row.createdAt, row.id)) break;
                        out.push_back(std::move(row));
                        continue;
                    }
                    if (!isTooLargeError(oneRes.error())) {
                        return oneRes.error();
                    }
                    const auto [metaSql, metaParams] = buildSingleKeySql(
                        "id, input_id, run_id, node_id, processed, processed_at, cursor, created_at, updated_at");
                    auto metaRes = sqlQueryRowsResult(metaSql, metaParams);
                    if (metaRes) {
                        if (metaRes.value().empty()) break;
                        TriggerInputRow row = sqlRowToInputMetadataOnly(metaRes.value()[0]);
                        if (!advanceRowCursor(row.createdAt, row.id)) break;
                        out.push_back(std::move(row));
                        continue;
                    }
                    if (!isTooLargeError(metaRes.error())) {
                        return metaRes.error();
                    }
                    const auto [keySql, keyParams] = buildSingleKeySql("created_at, id");
                    auto keyRes = sqlQueryRowsResult(keySql, keyParams);
                    if (!keyRes) return keyRes.error();
                    if (keyRes.value().empty()) break;
                    if (!advanceRowCursor(colStr(keyRes.value()[0], 0), colStr(keyRes.value()[0], 1))) break;
                }

                ++idx;
                chunkSize = std::min<std::size_t>(keys.size() - idx, 32U);
                curPerKey = basePerKey;
                continue;
            }
            return res.error();
        }
        out.reserve(out.size() + res.value().size());
        for (const auto& row : res.value()) {
            out.push_back(sqlRowToInput(row));
        }
        idx += count;
        chunkSize = std::min<std::size_t>(keys.size() - idx, 32U);
        curPerKey = basePerKey;
    }
    return out;
}

std::vector<TriggerInputRow> SchedulerStore::findAllUnprocessedInputs(int limit) {
    std::vector<TriggerInputRow> out;
    // SCH-PERF-1: fetch unprocessed inputs in one batched query instead of N per-trigger IPCs.
    if (const auto rows = sqlQueryRows(
            "SELECT id, input_id, run_id, node_id, payload_json, processed, processed_at, cursor, created_at, updated_at "
            "FROM trigger_inputs WHERE processed = 0 ORDER BY created_at ASC, id ASC LIMIT ?",
            Json::array({std::max(1, limit)}))) {
        out.reserve(rows->size());
        for (const auto& row : *rows) out.push_back(sqlRowToInput(row));
        return out;
    }
    try {
        const auto rows = rowsListAll(
            "trigger_input",
            Json::array({{{"column", "processed"}, {"op", "="}, {"value", 0}}}),
            Json::array({{{"column", "created_at"}, {"direction", "asc"}}}),
            nullptr,
            limit);
        out.reserve(rows.size());
        for (const auto& row : rows) out.push_back(jsonToInput(row));
    } catch (...) {
        return {};
    }
    return out;
}

std::optional<TriggerInputRow> SchedulerStore::findUnprocessedInputByInputId(const std::string& inputId) {
    try {
        const auto rows = rowsListAll(
            "trigger_input",
            Json::array({{{"column", "input_id"}, {"op", "="}, {"value", inputId}},
                         {{"column", "processed"}, {"op", "="}, {"value", 0}}}),
            Json::array(),
            nullptr,
            1);
        if (rows.empty()) return std::nullopt;
        return jsonToInput(rows.front());
    } catch (...) {
        return std::nullopt;
    }
}

bool SchedulerStore::markInputProcessed(const std::string& id, const std::string& nowIso) {
    for (int attempt = 0; attempt < 3; ++attempt) {
        try {
            const Json row = rowsGet("trigger_input", id, Json::array({"id", "updated_at"}));
            if (!row.is_object()) return false;
            const auto res = rowsWrite(Json{
                {"ops", Json::array({{
                    {"patch", "trigger_input"},
                    {"id", id},
                    {"expect", {{"updated_at", strField(row, "updated_at")}}},
                    {"set", {{"processed", 1}, {"processed_at", nowIso}, {"cursor", nullptr}}},
                    {"columns", Json::array({"id", "updated_at"})},
                }})},
            });
            if (res) return true;
            if (res.error().code != Errc::Conflict) return false;
        } catch (...) {
            return false;
        }
    }
    return false;
}

bool SchedulerStore::claimInputForLaunch(const std::string& id, const std::string& jobId, const std::string& nowIso) {
    const std::string claimCursor = "launch_claim:" + jobId;
    for (int attempt = 0; attempt < 3; ++attempt) {
        try {
            const Json row = rowsGet("trigger_input", id, Json::array({"id", "processed", "updated_at"}));
            if (!row.is_object()) return false;
            if (intField(row, "processed") != 0) return false;
            const auto res = rowsWrite(Json{
                {"ops", Json::array({{
                    {"patch", "trigger_input"},
                    {"id", id},
                    {"expect", {{"updated_at", strField(row, "updated_at")}}},
                    {"set", {{"processed", 1}, {"processed_at", nowIso}, {"cursor", claimCursor}}},
                    {"columns", Json::array({"id", "updated_at"})},
                }})},
            });
            if (res) return true;
            if (res.error().code != Errc::Conflict) return false;
        } catch (...) {
            return false;
        }
    }
    return false;
}

bool SchedulerStore::releaseInputClaim(const std::string& id, const std::string& jobId) {
    const std::string claimCursor = "launch_claim:" + jobId;
    for (int attempt = 0; attempt < 3; ++attempt) {
        try {
            const Json row = rowsGet("trigger_input", id, Json::array({"id", "cursor", "updated_at"}));
            if (!row.is_object()) return false;
            if (optStrField(row, "cursor") != std::optional<std::string>(claimCursor)) return true;
            const auto res = rowsWrite(Json{
                {"ops", Json::array({{
                    {"patch", "trigger_input"},
                    {"id", id},
                    {"expect", {{"updated_at", strField(row, "updated_at")}}},
                    {"set", {{"processed", 0}, {"processed_at", nullptr}, {"cursor", nullptr}}},
                    {"columns", Json::array({"id", "updated_at"})},
                }})},
            });
            if (res) return true;
            if (res.error().code != Errc::Conflict) return false;
        } catch (...) {
            return false;
        }
    }
    return false;
}

bool SchedulerStore::finalizeInputClaim(const std::string& id, const std::string& jobId) {
    const std::string claimCursor = "launch_claim:" + jobId;
    for (int attempt = 0; attempt < 3; ++attempt) {
        try {
            const Json row = rowsGet("trigger_input", id, Json::array({"id", "cursor", "updated_at"}));
            if (!row.is_object()) return false;
            if (optStrField(row, "cursor") != std::optional<std::string>(claimCursor)) return true;
            const auto res = rowsWrite(Json{
                {"ops", Json::array({{
                    {"patch", "trigger_input"},
                    {"id", id},
                    {"expect", {{"updated_at", strField(row, "updated_at")}}},
                    {"set", {{"cursor", nullptr}}},
                    {"columns", Json::array({"id", "updated_at"})},
                }})},
            });
            if (res) return true;
            if (res.error().code != Errc::Conflict) return false;
        } catch (...) {
            return false;
        }
    }
    return false;
}

bool SchedulerStore::finalizeInputClaimByJobId(const std::string& jobId) {
    try {
        const std::string claimCursor = "launch_claim:" + jobId;
        const auto rows = rowsListAll(
            "trigger_input",
            Json::array({{{"column", "cursor"}, {"op", "="}, {"value", claimCursor}}}),
            Json::array(),
            Json::array({"id"}),
            1);
        if (rows.empty()) return true;
        return finalizeInputClaim(strField(rows.front(), "id"), jobId);
    } catch (...) {
        return false;
    }
}

bool SchedulerStore::updateRegistrationColumns(const std::string& id, const Json& patch, const Json& events) {
    if (!patch.is_object()) return false;
    for (int attempt = 0; attempt < 3; ++attempt) {
        try {
            const Json row = rowsGet("trigger_registration", id, Json::array({"id", "updated_at"}));
            if (!row.is_object()) return false;
            Json set = Json::object();
            for (const char* key : {"enabled", "cursor", "last_fired_at", "last_error", "disabled_reason",
                                    "consecutive_failures", "run_count"}) {
                const auto it = patch.find(key);
                if (it == patch.end()) continue;
                if (std::string_view(key) == "enabled" && it->is_boolean()) {
                    set[key] = it->get<bool>() ? 1 : 0;
                } else {
                    set[key] = *it;
                }
            }
            if (set.empty()) return true;
            Json body{
                {"ops", Json::array({{
                    {"patch", "trigger_registration"},
                    {"id", id},
                    {"expect", {{"updated_at", strField(row, "updated_at")}}},
                    {"set", std::move(set)},
                    {"columns", Json::array({"id", "updated_at"})},
                }})},
            };
            if (events.is_array() && !events.empty()) body["events"] = events;
            const auto res = rowsWrite(body);
            if (res) return true;
            if (res.error().code != Errc::Conflict) return false;
        } catch (...) {
            return false;
        }
    }
    return false;
}

Result<std::optional<TriggerWorkflowRow>> SchedulerStore::loadWorkflowResult(
    const std::string& userId, const std::string& workflowId) {
    try {
        const Json row = rowsGet("workflow", workflowId, Json::array({"id", "user_id", "project_id", "name", "graph"}));
        if (!row.is_object() || strField(row, "user_id") != userId) {
            return std::optional<TriggerWorkflowRow>{std::nullopt};
        }
        std::string graphStr;
        if (const auto it = row.find("graph"); it != row.end()) {
            if (it->is_string()) graphStr = it->get<std::string>();
            else if (!it->is_null()) graphStr = it->dump();
        }
        return std::optional<TriggerWorkflowRow>{TriggerWorkflowRow{
            strField(row, "id"),
            strField(row, "user_id"),
            strField(row, "project_id"),
            strField(row, "name"),
            std::move(graphStr),
        }};
    } catch (const Refusal& refusal) {
        if (refusal.error.code == ErrorCode::NotFound) {
            return std::optional<TriggerWorkflowRow>{std::nullopt};
        }
        return Error{Errc::Internal, refusal.error.message, {}};
    } catch (const std::exception& ex) {
        return Error{Errc::Internal, ex.what(), {}};
    } catch (...) {
        return Error{Errc::Internal, "failed to load workflow", {}};
    }
}

std::optional<TriggerWorkflowRow> SchedulerStore::loadWorkflow(const std::string& userId, const std::string& workflowId) {
    auto res = loadWorkflowResult(userId, workflowId);
    if (!res) return std::nullopt;
    return std::move(res).value();
}

bool SchedulerStore::createJobRow(const std::string& jobId, const std::string& userId, const std::string& workflowId,
                                  const std::string& projectId, const std::string& name, const std::string& graphJson,
                                  const Json& params, const std::string& nowIso, const std::string& status,
                                  const std::optional<std::string>& workerId) {
    try {
        const std::string resolvedProject = projectId.empty() ? std::string("default") : projectId;
        Json parsedGraph = Json::parse(graphJson, nullptr, false);
        if (parsedGraph.is_discarded()) parsedGraph = Json::object();
        Json values{
            {"id", jobId},
            {"user_id", userId},
            {"job_type", "workflow"},
            {"status", status},
            {"workflow_id", workflowId},
            {"project_id", resolvedProject},
            {"name", name},
            {"started_at", nowIso},
            {"created_at", nowIso},
            {"updated_at", nowIso},
            {"graph", std::move(parsedGraph)},
            {"params", params.is_null() ? Json::object() : params},
        };
        if (workerId && !workerId->empty()) {
            values["worker_id"] = *workerId;
        }
        Json body{
            {"ops", Json::array({{{"put", "job"}, {"values", std::move(values)}}})},
            {"events", Json::array({{
                {"kind", "job"},
                {"id", jobId},
                {"projectId", answeredProject(userId, resolvedProject)},
                {"change", "created"},
                {"revision", {{"updatedAt", nowIso}}},
            }})},
        };
        return rowsWrite(body).has_value();
    } catch (...) {
        return false;
    }
}

bool SchedulerStore::markJobRunning(const std::string& jobId, const std::string& workerId, const std::string& nowIso) {
    for (int attempt = 0; attempt < 3; ++attempt) {
        try {
            const Json row = rowsGet("job", jobId, Json::array({"id", "user_id", "project_id", "status", "updated_at"}));
            if (!row.is_object()) return false;
            const std::string curStatus = strField(row, "status");
            if (curStatus == "completed" || curStatus == "failed" || curStatus == "cancelled") {
                return false;
            }
            Json set{
                {"status", "running"},
                {"worker_id", workerId},
                {"started_at", nowIso},
            };
            Json body{
                {"ops", Json::array({{
                    {"patch", "job"},
                    {"id", jobId},
                    {"expect", {{"updated_at", strField(row, "updated_at")}}},
                    {"set", std::move(set)},
                    {"columns", Json::array({"id", "updated_at"})},
                }})},
                {"events", Json::array({{
                    {"kind", "job"},
                    {"id", jobId},
                    {"projectId", answeredProject(strField(row, "user_id"), strField(row, "project_id"))},
                    {"change", "updated"},
                    {"revision", {{"updatedAt", nowIso}}},
                }})},
            };
            const auto res = rowsWrite(body);
            if (res) return true;
            if (res.error().code != Errc::Conflict) return false;
        } catch (...) {
            return false;
        }
    }
    return false;
}

bool SchedulerStore::finishJobRow(const std::string& jobId, const std::string& status, const std::optional<std::string>& error,
                                  const std::string& nowIso) {
    for (int attempt = 0; attempt < 3; ++attempt) {
        try {
            const Json row = rowsGet("job", jobId, Json::array({"id", "user_id", "project_id", "status", "updated_at"}));
            if (!row.is_object()) return false;
            const std::string curStatus = strField(row, "status");
            if (curStatus == "completed" || curStatus == "failed" || curStatus == "cancelled") {
                return true;
            }
            Json set{
                {"status", status},
                {"finished_at", nowIso},
                {"error", error ? Json(*error) : Json(nullptr)},
                {"error_message", error ? Json(*error) : Json(nullptr)},
            };
            if (status == "completed") set["completed_at"] = nowIso;
            if (status == "failed") set["failed_at"] = nowIso;
            Json body{
                {"ops", Json::array({{
                    {"patch", "job"},
                    {"id", jobId},
                    {"expect", {{"updated_at", strField(row, "updated_at")}}},
                    {"set", std::move(set)},
                    {"columns", Json::array({"id", "updated_at"})},
                }})},
                {"events", Json::array({{
                    {"kind", "job"},
                    {"id", jobId},
                    {"projectId", answeredProject(strField(row, "user_id"), strField(row, "project_id"))},
                    {"change", "updated"},
                    {"revision", {{"updatedAt", nowIso}}},
                }})},
            };
            const auto res = rowsWrite(body);
            if (res) return true;
            if (res.error().code != Errc::Conflict) return false;
        } catch (...) {
            return false;
        }
    }
    return false;
}

Result<PythonWorkerSettings> SchedulerStore::loadPythonWorkerSettings(const std::string& userId) {
    // ASTRA-F-CPP-7: distinguish failed settings lookup from an empty settings set.
    const auto rows = sqlQueryRowsResult(
        "SELECT key, value FROM nodetool_settings "
        "WHERE user_id = ? AND key IN ("
        "'NODETOOL_PYTHON_WORKER_URL', 'python_worker_url', 'NODETOOL_WORKER_URL', "
        "'NODETOOL_PYTHON_WORKER_TOKEN', 'python_worker_token', 'NODETOOL_WORKER_TOKEN', "
        "'NODETOOL_PYTHON_BRIDGE_CMD', 'python_worker_cmd')",
        Json::array({userId}));
    if (!rows) return rows.error();
    if (!rows.value().is_array()) {
        return Error{Errc::Internal, "malformed Python worker settings response", {}};
    }

    auto trimAscii = [](std::string_view input) -> std::string {
        const std::size_t first = input.find_first_not_of(" \t\r\n");
        if (first == std::string_view::npos) return {};
        const std::size_t last = input.find_last_not_of(" \t\r\n");
        return std::string(input.substr(first, last - first + 1));
    };

    std::unordered_map<std::string, std::string> byKey;
    for (const auto& row : rows.value()) {
        const std::string k = colStr(row, 0);
        const std::string v = trimAscii(colStr(row, 1));
        if (!k.empty() && !v.empty()) {
            byKey.emplace(k, v);
        }
    }
    auto pick = [&](std::initializer_list<const char*> keys) -> std::string {
        for (const char* k : keys) {
            if (const auto it = byKey.find(k); it != byKey.end() && !it->second.empty()) {
                return it->second;
            }
        }
        return {};
    };
    PythonWorkerSettings out;
    out.url = pick({"NODETOOL_PYTHON_WORKER_URL", "python_worker_url", "NODETOOL_WORKER_URL"});
    out.token = pick({"NODETOOL_PYTHON_WORKER_TOKEN", "python_worker_token", "NODETOOL_WORKER_TOKEN"});
    out.cmd = pick({"NODETOOL_PYTHON_BRIDGE_CMD", "python_worker_cmd"});
    return out;
}

} // namespace nodetool::daemon::scheduler
