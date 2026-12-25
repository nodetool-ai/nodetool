#include "trigger_store.h"

#include "save_sql.h"
#include "store_common.h"

#include "nodetool/daemon/transport.h"
#include "nodetool/daemon/wire/paths.h"

#include <chrono>
#include <set>
#include <unordered_map>
#include <utility>
#include <vector>

namespace nodetool::daemon::server::triggers {

namespace {

using Json = nlohmann::json;
using savesql::Cell;
using savesql::Row;
using savesql::Statement;

struct SyncRegistrationRow {
    std::string id;
    std::string nodeId;
    std::string kind;
    Json configJson = Json::object();
    bool enabled = false;
    std::optional<std::string> cursor;
    std::optional<std::string> lastFiredAt;
    std::optional<std::string> lastError;
    std::string createdAt;

    [[nodiscard]] ScheduleRowView toTimingInput() const {
        return ScheduleRowView{kind, configJson, enabled, createdAt, cursor, lastFiredAt};
    }
};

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

SyncRegistrationRow rowToRegistration(const Row& row) {
    SyncRegistrationRow out;
    out.id = savesql::textOf(row, "id");
    out.nodeId = savesql::textOf(row, "node_id");
    out.kind = savesql::textOf(row, "kind");
    out.configJson = parseObjectOrEmpty(savesql::optionalText(row, "config_json"));
    out.enabled = savesql::integerOf(row, "enabled") != 0;
    out.cursor = savesql::optionalText(row, "cursor");
    out.lastFiredAt = savesql::optionalText(row, "last_fired_at");
    out.lastError = savesql::optionalText(row, "last_error");
    out.createdAt = savesql::textOf(row, "created_at");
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

bool configPropsChanged(const SyncRegistrationRow* previous, const Json& nextProps) {
    if (previous == nullptr) return true;
    return stripWebhookBookkeeping(previous->configJson) != nextProps;
}

void anchorCronCursor(SyncRegistrationRow& reg, std::int64_t nowMs) {
    if (scheduleCronSettings(reg.toTimingInput()).has_value()) {
        reg.cursor = isoFromMs(nowMs);
    }
}

} // namespace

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

    std::vector<SyncRegistrationRow> existing;
    std::unordered_map<std::string, std::size_t> existingByNode;
    {
        Statement q(db, "SELECT id, node_id, kind, config_json, enabled, cursor, last_fired_at, last_error, created_at "
                        "FROM trigger_registrations WHERE workflow_id = ?");
        q.text(workflowId);
        while (q.row()) {
            SyncRegistrationRow row = rowToRegistration(q.all());
            existingByNode[row.nodeId] = existing.size();
            existing.push_back(std::move(row));
        }
        if (q.failed()) return false;
    }

    const std::string stamp = isoFromMs(nowMs);
    for (const auto& entry : entries) {
        const auto it = existingByNode.find(entry.nodeId);
        const SyncRegistrationRow* current = it == existingByNode.end() ? nullptr : &existing[it->second];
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
            } else {
                scheduleErr = intervalScheduleError(entry.props);
            }
        }

        const bool enabled = scheduleErr.has_value() ? false : wasEnabled;

        if (current != nullptr) {
            SyncRegistrationRow updated = *current;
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

    for (const auto& reg : existing) {
        if (triggerNodeIds.find(reg.nodeId) == triggerNodeIds.end()) {
            Statement del(db, "DELETE FROM trigger_registrations WHERE id = ?");
            if (!del.text(reg.id).done()) return false;
        }
    }

    return true;
}

} // namespace nodetool::daemon::server::triggers
