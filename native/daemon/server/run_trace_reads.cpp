#include "run_trace_reads.h"

#include "save_sql.h"

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <map>
#include <optional>
#include <set>
#include <string>
#include <unordered_map>
#include <unordered_set>
#include <utility>
#include <vector>

namespace nodetool::daemon::server::runtraces {
namespace {

using savesql::Cell;
using savesql::Row;
using savesql::Statement;
using store::Json;
using wire::ErrorCode;

constexpr int kDefaultRunLimit = 50;
constexpr int kMaxRunLimit = 200;
constexpr int kDefaultTraceLimit = 500;
constexpr int kMaxTraceLimit = 1000;
constexpr int kDefaultLogLimit = 100;
constexpr int kMaxLogLimit = 500;
constexpr std::size_t kSummarySpanLimit = 20;

std::string text(const Row& row, std::string_view column) { return savesql::textOf(row, column); }

std::int64_t integer(const Row& row, std::string_view column) {
    return savesql::integerOf(row, column);
}

bool flagOf(const Row& row, std::string_view column) { return integer(row, column) != 0; }

int boundedInt(const Json& input, const char* key, int fallback, int minVal, int maxVal) {
    if (!input.is_object()) return fallback;
    const auto it = input.find(key);
    if (it == input.end() || !it->is_number_integer()) return fallback;
    const int value = it->get<int>();
    return std::clamp(value, minVal, maxVal);
}

bool boolOf(const Json& input, const char* key, bool fallback = false) {
    if (!input.is_object()) return fallback;
    const auto it = input.find(key);
    return it != input.end() && it->is_boolean() ? it->get<bool>() : fallback;
}

std::optional<double> optDouble(const Json& input, const char* key) {
    if (!input.is_object()) return std::nullopt;
    const auto it = input.find(key);
    if (it != input.end() && it->is_number()) return it->get<double>();
    return std::nullopt;
}

double numberOf(const Json& obj, const char* key, double fallback = 0.0) {
    if (!obj.is_object()) return fallback;
    const auto it = obj.find(key);
    return it != obj.end() && it->is_number() ? it->get<double>() : fallback;
}

std::string strOf(const Json& obj, const char* key) {
    if (!obj.is_object()) return {};
    const auto it = obj.find(key);
    return it != obj.end() && it->is_string() ? it->get<std::string>() : std::string();
}

bool hex12(std::string_view value) noexcept {
    if (value.size() != 12) return false;
    for (unsigned char c : value) {
        if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'))) return false;
    }
    return true;
}

struct RunRow {
    std::string id;
    std::string userId;
    std::string kind;
    std::string sourceId;
    std::optional<std::string> parentRunId;
    std::string canonicalRootId;
    std::string traceId;
    std::optional<std::string> rootSpanId;
    std::string origin;
    std::string status;
    std::string startedAt;
    std::optional<std::string> endedAt;
    std::optional<double> costUsd;
    std::optional<std::string> error;
    bool contentExpired = false;
    bool truncated = false;
    bool incomplete = false;
    Json parents = Json::array();
    std::int64_t spanCount = 0;
    std::int64_t eventCount = 0;
};

RunRow decodeRunRow(const Row& row) {
    RunRow out;
    out.id = text(row, "id");
    out.userId = text(row, "user_id");
    out.kind = text(row, "kind");
    out.sourceId = text(row, "source_id");
    out.parentRunId = savesql::optionalText(row, "parent_run_id");
    out.canonicalRootId = text(row, "canonical_root_id");
    out.traceId = text(row, "trace_id");
    out.rootSpanId = savesql::optionalText(row, "root_span_id");
    out.origin = text(row, "origin");
    out.status = text(row, "status");
    out.startedAt = text(row, "started_at");
    out.endedAt = savesql::optionalText(row, "ended_at");
    const Cell costCell = savesql::cellOf(row, "cost_usd");
    if (const auto* d = std::get_if<double>(&costCell)) out.costUsd = *d;
    else if (const auto* i = std::get_if<std::int64_t>(&costCell)) out.costUsd = static_cast<double>(*i);
    out.error = savesql::optionalText(row, "error");
    out.contentExpired = flagOf(row, "content_expired");
    out.truncated = flagOf(row, "truncated");
    out.incomplete = flagOf(row, "incomplete");
    Json parsed = Json::parse(text(row, "parents"), nullptr, false);
    if (parsed.is_array()) out.parents = std::move(parsed);
    out.spanCount = integer(row, "span_count");
    out.eventCount = integer(row, "event_count");
    return out;
}

Json publicRunRecord(const RunRow& run) {
    Json parents = Json::array();
    const std::size_t maxParents = std::min<std::size_t>(run.parents.size(), 20);
    for (std::size_t i = 0; i < maxParents; ++i) parents.push_back(run.parents[i]);
    Json errorJson = nullptr;
    if (run.error) errorJson = run.error->substr(0, 500);
    return Json{{"id", run.id},
                {"kind", run.kind},
                {"source_id", run.sourceId},
                {"parent_run_id", run.parentRunId ? Json(*run.parentRunId) : Json(nullptr)},
                {"canonical_root_id", run.canonicalRootId},
                {"trace_id", run.traceId},
                {"root_span_id", run.rootSpanId ? Json(*run.rootSpanId) : Json(nullptr)},
                {"origin", run.origin},
                {"status", run.status},
                {"started_at", run.startedAt},
                {"ended_at", run.endedAt ? Json(*run.endedAt) : Json(nullptr)},
                {"cost_usd", run.costUsd ? Json(*run.costUsd) : Json(nullptr)},
                {"error", std::move(errorJson)},
                {"content_expired", run.contentExpired},
                {"truncated", run.truncated},
                {"incomplete", run.incomplete},
                {"parents", std::move(parents)},
                {"parents_limited", run.parents.size() > 20},
                {"span_count", run.spanCount},
                {"event_count", run.eventCount}};
}

bool matchesParentId(std::string_view stored, std::string_view filter) {
    if (stored == filter) return true;
    return hex12(filter) && stored.starts_with(filter);
}

bool hasParent(const RunRow& run, std::string_view kind, std::string_view id) {
    if (run.kind == kind && matchesParentId(run.sourceId, id)) return true;
    for (const auto& entry : run.parents) {
        if (entry.is_object() && strOf(entry, "kind") == kind && matchesParentId(strOf(entry, "id"), id)) return true;
    }
    return false;
}

std::string encodeRunCursor(const RunRow& run) {
    return run.startedAt + "\x1f" + run.id;
}

bool parseRunCursor(const std::string& cursor, std::string& startedAt, std::string& id) {
    const auto sep = cursor.find('\x1f');
    if (sep == std::string::npos || sep == 0 || sep + 1 >= cursor.size()) return false;
    startedAt = cursor.substr(0, sep);
    id = cursor.substr(sep + 1);
    return true;
}

// Recombines split metadata and content JSON matching recombineTraceRecord in @nodetool-ai/protocol.
Json recombineRecord(const Json& metadata, const Json& content) {
    if (!metadata.is_object()) return Json::object();
    Json out = metadata;
    if (!out.contains("attributes") || !out["attributes"].is_object()) out["attributes"] = Json::object();
    if (!out.contains("resource") || !out["resource"].is_object()) out["resource"] = Json::object();
    if (!out.contains("events") || !out["events"].is_array()) out["events"] = Json::array();
    if (!content.is_object()) return out;

    if (const auto attrs = content.find("attributes"); attrs != content.end() && attrs->is_object()) {
        for (const auto& [k, v] : attrs->items()) out["attributes"][k] = v;
    }
    if (const auto res = content.find("resource"); res != content.end() && res->is_object()) {
        for (const auto& [k, v] : res->items()) out["resource"][k] = v;
    }
    if (const auto status = content.find("status"); status != content.end() && status->is_object()) {
        if (!out.contains("status") || !out["status"].is_object()) out["status"] = Json::object();
        for (const auto& [k, v] : status->items()) out["status"][k] = v;
    }
    if (const auto events = content.find("events"); events != content.end() && events->is_array()) {
        std::unordered_map<std::string, std::size_t> byId;
        for (std::size_t i = 0; i < out["events"].size(); ++i) {
            const std::string eid = strOf(out["events"][i], "id");
            if (!eid.empty()) byId[eid] = i;
        }
        for (const auto& ev : *events) {
            if (!ev.is_object()) continue;
            const std::string eid = strOf(ev, "id");
            if (!eid.empty()) {
                if (const auto found = byId.find(eid); found != byId.end()) {
                    Json& target = out["events"][found->second];
                    if (ev.contains("attributes") && ev["attributes"].is_object()) {
                        if (!target.contains("attributes") || !target["attributes"].is_object()) target["attributes"] = Json::object();
                        for (const auto& [k, v] : ev["attributes"].items()) target["attributes"][k] = v;
                    }
                    if (ev.contains("name") && ev["name"].is_string()) target["name"] = ev["name"];
                    continue;
                }
            }
            out["events"].push_back(ev);
        }
    }
    return out;
}

struct SpanRow {
    std::string runId;
    std::string spanId;
    std::int64_t cursor = 0;
    Json metadata;
    Json content;
    bool hasContent = false;
    std::optional<std::string> errorSummary;
    bool contentExpired = false;
    bool truncated = false;
    bool incomplete = false;
};

double startTimeMs(const SpanRow& row) { return numberOf(row.metadata, "start_time_ms", 0.0); }
double endTimeMs(const SpanRow& row) { return numberOf(row.metadata, "end_time_ms", 0.0); }
double durationMs(const SpanRow& row) { return numberOf(row.metadata, "duration_ms", 0.0); }
std::string parentSpanId(const SpanRow& row) { return strOf(row.metadata, "parent_span_id"); }
std::string spanName(const SpanRow& row) { return strOf(row.metadata, "name"); }
std::string statusCode(const SpanRow& row) {
    if (!row.metadata.is_object()) return {};
    const auto it = row.metadata.find("status");
    return it != row.metadata.end() && it->is_object() ? strOf(*it, "code") : std::string();
}

bool compareSpans(const SpanRow& a, const SpanRow& b) {
    const double sa = startTimeMs(a);
    const double sb = startTimeMs(b);
    if (sa != sb) return sa < sb;
    return a.spanId < b.spanId;
}

std::vector<Row> queryRows(sqlite3* db, const std::string& sql, const std::vector<Cell>& params) {
    Statement stmt(db, sql);
    for (const auto& p : params) stmt.cell(p);
    std::vector<Row> rows;
    while (stmt.row()) rows.push_back(stmt.all());
    store::requireOk(db, stmt, "run trace read");
    return rows;
}

RunRow resolveRun(sqlite3* db, const std::string& userId, const std::string& id) {
    if (id.empty()) throw store::refuse(ErrorCode::Validation, "id is required");
    const bool prefix = hex12(id);
    const std::string sql = prefix
        ? "SELECT * FROM nodetool_run_traces WHERE user_id = ? AND id LIKE ? LIMIT 2"
        : "SELECT * FROM nodetool_run_traces WHERE user_id = ? AND id = ? LIMIT 1";
    const auto rows = queryRows(db, sql, {Cell(userId), Cell(prefix ? id + "%" : id)});
    if (rows.empty()) throw store::refuse(ErrorCode::NotFound, "Run not found");
    if (rows.size() > 1) throw store::refuse(ErrorCode::Conflict, "Run prefix is ambiguous");
    return decodeRunRow(rows.front());
}

std::vector<SpanRow> loadSpans(sqlite3* db, const std::string& userId, const RunRow& run, bool loadContent) {
    const std::string sql = loadContent
        ? "SELECT run_id, span_id, cursor, metadata, content, error_summary, content_expired, truncated, incomplete "
          "FROM nodetool_run_spans WHERE user_id = ? AND trace_id = ? ORDER BY cursor ASC"
        : "SELECT run_id, span_id, cursor, metadata, (content IS NOT NULL) AS has_content, error_summary, content_expired, truncated, incomplete "
          "FROM nodetool_run_spans WHERE user_id = ? AND trace_id = ? ORDER BY cursor ASC";
    const auto raw = queryRows(db, sql, {Cell(userId), Cell(run.traceId)});
    std::vector<SpanRow> out;
    out.reserve(raw.size());
    for (const auto& r : raw) {
        SpanRow span;
        span.runId = text(r, "run_id");
        span.spanId = text(r, "span_id");
        span.cursor = integer(r, "cursor");
        span.metadata = Json::parse(text(r, "metadata"), nullptr, false);
        if (!span.metadata.is_object()) span.metadata = Json::object();
        if (loadContent) {
            if (const auto c = savesql::optionalText(r, "content"); c && !c->empty()) {
                span.content = Json::parse(*c, nullptr, false);
                span.hasContent = span.content.is_object();
            }
        } else {
            span.hasContent = flagOf(r, "has_content");
        }
        span.errorSummary = savesql::optionalText(r, "error_summary");
        span.contentExpired = flagOf(r, "content_expired");
        span.truncated = flagOf(r, "truncated");
        span.incomplete = flagOf(r, "incomplete");
        out.push_back(std::move(span));
    }
    return out;
}

struct OrderedSpan {
    std::size_t index;
    int depth;
};

struct SpanTree {
    std::vector<OrderedSpan> ordered;
    std::unordered_map<std::string, std::size_t> byId;
    std::unordered_map<std::string, std::vector<std::size_t>> children;
    bool incomplete = false;
};

SpanTree buildTree(const std::vector<SpanRow>& rows) {
    std::vector<std::size_t> sorted(rows.size());
    for (std::size_t i = 0; i < rows.size(); ++i) sorted[i] = i;
    std::sort(sorted.begin(), sorted.end(), [&](std::size_t a, std::size_t b) { return compareSpans(rows[a], rows[b]); });

    SpanTree tree;
    for (std::size_t idx : sorted) tree.byId[rows[idx].spanId] = idx;

    std::vector<std::size_t> roots;
    for (std::size_t idx : sorted) {
        const std::string parent = parentSpanId(rows[idx]);
        if (!parent.empty() && tree.byId.contains(parent) && parent != rows[idx].spanId) {
            tree.children[parent].push_back(idx);
        } else {
            roots.push_back(idx);
            if (!parent.empty()) tree.incomplete = true;
        }
    }

    std::unordered_set<std::string> seen;
    const auto visit = [&](std::size_t root) {
        std::vector<OrderedSpan> queue{{root, 0}};
        for (std::size_t q = 0; q < queue.size(); ++q) {
            const auto entry = queue[q];
            const std::string& sid = rows[entry.index].spanId;
            if (!seen.insert(sid).second) continue;
            tree.ordered.push_back(entry);
            if (const auto it = tree.children.find(sid); it != tree.children.end()) {
                for (std::size_t child : it->second) queue.push_back({child, entry.depth + 1});
            }
        }
    };
    for (std::size_t r : roots) visit(r);
    for (std::size_t idx : sorted) {
        if (!seen.contains(rows[idx].spanId)) {
            tree.incomplete = true;
            visit(idx);
        }
    }
    return tree;
}

std::vector<SpanRow> scopeSpans(const RunRow& run, std::vector<SpanRow> all) {
    if (!run.parentRunId) return all;
    if (!run.rootSpanId) {
        std::erase_if(all, [&](const SpanRow& s) { return s.runId != run.id; });
        return all;
    }
    const SpanTree tree = buildTree(all);
    std::unordered_set<std::string> allowed;
    std::vector<std::string> queue{*run.rootSpanId};
    for (std::size_t q = 0; q < queue.size(); ++q) {
        const std::string sid = queue[q];
        if (!allowed.insert(sid).second) continue;
        if (const auto it = tree.children.find(sid); it != tree.children.end()) {
            for (std::size_t child : it->second) queue.push_back(all[child].spanId);
        }
    }
    std::erase_if(all, [&](const SpanRow& s) { return !allowed.contains(s.spanId); });
    return all;
}

Json flagsJson(const RunRow& run, const std::vector<SpanRow>& rows, bool treeIncomplete) {
    bool expired = run.contentExpired;
    bool truncated = run.truncated;
    bool incomplete = run.incomplete || treeIncomplete;
    bool hasContent = false;
    for (const auto& row : rows) {
        expired = expired || row.contentExpired;
        truncated = truncated || row.truncated;
        incomplete = incomplete || row.incomplete;
        hasContent = hasContent || row.hasContent;
    }
    const std::string contentState = run.origin == "public" ? "public" : expired ? "expired" : hasContent ? "available" : "absent";
    return Json{{"content_state", contentState}, {"content_expired", expired}, {"truncated", truncated}, {"incomplete", incomplete}};
}

Json spanSummary(const SpanRow& row) {
    const std::string parent = parentSpanId(row);
    return Json{{"span_id", row.spanId},
                {"parent_span_id", parent.empty() ? Json(nullptr) : Json(parent)},
                {"name", spanName(row)},
                {"status", statusCode(row)},
                {"duration_ms", durationMs(row)},
                {"error", row.errorSummary ? Json(row.errorSummary->substr(0, 500)) : Json(nullptr)}};
}

Json handleList(sqlite3* db, const std::string& userId, const Json& input) {
    const int limit = boundedInt(input, "limit", kDefaultRunLimit, 1, kMaxRunLimit);
    const std::string kind = strOf(input, "kind");
    const std::string status = strOf(input, "status");
    const std::string workflowId = strOf(input, "workflow_id");
    const std::string appId = strOf(input, "app_id");
    const std::string cursor = strOf(input, "cursor");

    std::string sql = "SELECT * FROM nodetool_run_traces WHERE user_id = ?";
    std::vector<Cell> params{Cell(userId)};
    if (!kind.empty()) {
        sql += " AND kind = ?";
        params.emplace_back(kind);
    }
    if (!status.empty()) {
        sql += " AND status = ?";
        params.emplace_back(status);
    }
    if (!cursor.empty()) {
        std::string cursorStarted;
        std::string cursorId;
        if (parseRunCursor(cursor, cursorStarted, cursorId)) {
            sql += " AND (started_at < ? OR (started_at = ? AND id < ?))";
            params.emplace_back(cursorStarted);
            params.emplace_back(cursorStarted);
            params.emplace_back(cursorId);
        }
    }
    const bool parentFilter = !workflowId.empty() || !appId.empty();
    std::vector<RunRow> matched;
    matched.reserve(static_cast<std::size_t>(limit) + 1);
    if (!parentFilter) {
        sql += " ORDER BY started_at DESC, id DESC LIMIT " + std::to_string(limit + 1);
        for (const auto& r : queryRows(db, sql, params)) {
            matched.push_back(decodeRunRow(r));
        }
    } else {
        // Scan in batches so older matching rows beyond the first 1000 are still reachable.
        constexpr std::size_t kBatchSize = 500;
        std::string batchStarted;
        std::string batchId;
        bool hasBatchCursor = false;
        while (matched.size() <= static_cast<std::size_t>(limit)) {
            std::string batchSql = sql;
            std::vector<Cell> batchParams = params;
            if (hasBatchCursor) {
                batchSql += " AND (started_at < ? OR (started_at = ? AND id < ?))";
                batchParams.emplace_back(batchStarted);
                batchParams.emplace_back(batchStarted);
                batchParams.emplace_back(batchId);
            }
            batchSql += " ORDER BY started_at DESC, id DESC LIMIT " + std::to_string(kBatchSize);
            const auto raw = queryRows(db, batchSql, batchParams);
            if (raw.empty()) break;
            for (const auto& r : raw) {
                RunRow run = decodeRunRow(r);
                batchStarted = run.startedAt;
                batchId = run.id;
                hasBatchCursor = true;
                if (!workflowId.empty() && !hasParent(run, "workflow", workflowId)) continue;
                if (!appId.empty() && !hasParent(run, "app", appId)) continue;
                matched.push_back(std::move(run));
                if (matched.size() > static_cast<std::size_t>(limit)) break;
            }
            if (raw.size() < kBatchSize) break;
        }
    }

    const bool hasMore = matched.size() > static_cast<std::size_t>(limit);
    if (hasMore) matched.pop_back();
    Json runs = Json::array();
    for (const auto& run : matched) runs.push_back(publicRunRecord(run));
    Json nextCursor = (hasMore && !matched.empty()) ? Json(encodeRunCursor(matched.back())) : Json(nullptr);
    return Json{{"runs", std::move(runs)}, {"next_cursor", std::move(nextCursor)}};
}

Json handleGet(sqlite3* db, const std::string& userId, const Json& input) {
    const RunRow run = resolveRun(db, userId, strOf(input, "id"));
    const std::vector<SpanRow> rows = scopeSpans(run, loadSpans(db, userId, run, false));
    const SpanTree tree = buildTree(rows);

    std::unordered_map<std::string, int> depths;
    for (const auto& entry : tree.ordered) depths[rows[entry.index].spanId] = entry.depth;

    std::optional<std::size_t> failedIdx;
    for (std::size_t i = 0; i < rows.size(); ++i) {
        if (statusCode(rows[i]) != "ERROR") continue;
        if (!failedIdx) {
            failedIdx = i;
            continue;
        }
        const auto& cur = rows[i];
        const auto& best = rows[*failedIdx];
        const double ce = endTimeMs(cur);
        const double be = endTimeMs(best);
        const int cd = depths[cur.spanId];
        const int bd = depths[best.spanId];
        if (ce < be || (ce == be && (cd > bd || (cd == bd && compareSpans(cur, best))))) {
            failedIdx = i;
        }
    }

    std::vector<std::size_t> failurePath;
    if (failedIdx) {
        std::unordered_set<std::string> visited;
        std::optional<std::size_t> cur = failedIdx;
        while (cur && visited.insert(rows[*cur].spanId).second) {
            failurePath.push_back(*cur);
            const std::string parent = parentSpanId(rows[*cur]);
            const auto it = parent.empty() ? tree.byId.end() : tree.byId.find(parent);
            cur = it == tree.byId.end() ? std::nullopt : std::optional<std::size_t>(it->second);
        }
        std::reverse(failurePath.begin(), failurePath.end());
    }

    std::map<std::string, int> counts;
    std::map<std::string, double> costs;
    std::size_t eventCount = 0;
    for (const auto& row : rows) {
        counts[spanName(row)] += 1;
        if (row.metadata.contains("events") && row.metadata["events"].is_array()) {
            eventCount += row.metadata["events"].size();
        }
        if (row.metadata.contains("attributes") && row.metadata["attributes"].is_object()) {
            const auto& attrs = row.metadata["attributes"];
            if (const auto costIt = attrs.find("gen_ai.usage.cost_usd"); costIt != attrs.end() && costIt->is_number()) {
                const double cost = costIt->get<double>();
                if (std::isfinite(cost)) {
                    std::string provider = strOf(attrs, "llm.provider");
                    if (provider.empty()) provider = strOf(attrs, "gen_ai.system");
                    if (provider.empty()) provider = strOf(attrs, "generation.provider");
                    if (!provider.empty()) costs[provider.substr(0, 200)] += cost;
                }
            }
        }
    }

    std::vector<std::size_t> slowest(rows.size());
    for (std::size_t i = 0; i < rows.size(); ++i) slowest[i] = i;
    std::sort(slowest.begin(), slowest.end(), [&](std::size_t a, std::size_t b) {
        const double da = durationMs(rows[a]);
        const double dbVal = durationMs(rows[b]);
        if (da != dbVal) return da > dbVal;
        return compareSpans(rows[a], rows[b]);
    });

    Json failurePathJson = Json::array();
    if (failurePath.size() > kSummarySpanLimit) {
        for (std::size_t i = 0; i < kSummarySpanLimit - 1; ++i) failurePathJson.push_back(spanSummary(rows[failurePath[i]]));
        failurePathJson.push_back(spanSummary(rows[failurePath.back()]));
    } else {
        for (std::size_t idx : failurePath) failurePathJson.push_back(spanSummary(rows[idx]));
    }

    Json slowestJson = Json::array();
    for (std::size_t i = 0; i < std::min(slowest.size(), kSummarySpanLimit); ++i) {
        slowestJson.push_back(spanSummary(rows[slowest[i]]));
    }

    Json costsJson = Json::object();
    std::size_t costCount = 0;
    for (const auto& [provider, total] : costs) {
        if (++costCount > 20) break;
        costsJson[provider] = total;
    }

    Json countsJson = Json::object();
    std::size_t nameCount = 0;
    for (const auto& [name, count] : counts) {
        if (++nameCount > 50) break;
        countsJson[name] = count;
    }

    Json summary = flagsJson(run, rows, tree.incomplete);
    summary["first_failed_span_id"] = failedIdx ? Json(rows[*failedIdx].spanId) : Json(nullptr);
    summary["failure_path"] = std::move(failurePathJson);
    summary["cost_by_provider"] = std::move(costsJson);
    summary["slowest_spans"] = std::move(slowestJson);
    summary["counts_by_name"] = std::move(countsJson);
    summary["span_count"] = static_cast<std::int64_t>(rows.size());
    summary["event_count"] = static_cast<std::int64_t>(eventCount);
    summary["documents"] = Json::array();
    summary["documents_limited"] = false;
    summary["generation_ids"] = Json::array();
    summary["document_ids"] = Json::array();
    summary["summary_truncated"] = failurePath.size() > kSummarySpanLimit || counts.size() > 50 || costs.size() > 20;

    return Json{{"run", publicRunRecord(run)}, {"summary", std::move(summary)}};
}

Json handleTrace(sqlite3* db, const std::string& userId, const Json& input) {
    const std::string focusSpanId = strOf(input, "focus_span_id");
    const bool includeContent = boolOf(input, "include_content", false);
    if (includeContent && focusSpanId.empty()) {
        throw store::refuse(ErrorCode::Validation, "Content drill-down requires focus_span_id");
    }
    const int depthLimit = boundedInt(input, "depth", 64, 0, 256);
    const int limit = boundedInt(input, "limit", kDefaultTraceLimit, 1, kMaxTraceLimit);
    const std::string nameFilter = strOf(input, "name");
    const bool errorsOnly = boolOf(input, "errors_only", false);

    const RunRow run = resolveRun(db, userId, strOf(input, "id"));
    std::vector<SpanRow> rows = scopeSpans(run, loadSpans(db, userId, run, false));
    if (includeContent && !focusSpanId.empty()) {
        const auto contentRows = queryRows(
            db,
            "SELECT span_id, content FROM nodetool_run_spans WHERE user_id = ? AND trace_id = ? AND span_id = ? LIMIT 1",
            {Cell(userId), Cell(run.traceId), Cell(focusSpanId)});
        if (!contentRows.empty()) {
            if (const auto c = savesql::optionalText(contentRows.front(), "content"); c && !c->empty()) {
                Json parsed = Json::parse(*c, nullptr, false);
                if (parsed.is_object()) {
                    for (auto& row : rows) {
                        if (row.spanId == focusSpanId) {
                            row.content = std::move(parsed);
                            row.hasContent = true;
                            break;
                        }
                    }
                }
            }
        }
    }
    const SpanTree tree = buildTree(rows);

    std::vector<OrderedSpan> entries = tree.ordered;
    if (!focusSpanId.empty()) {
        const auto found = tree.byId.find(focusSpanId);
        if (found == tree.byId.end()) throw store::refuse(ErrorCode::NotFound, "Span not found in run");
        entries.clear();
        std::unordered_set<std::string> seen;
        std::vector<OrderedSpan> queue{{found->second, 0}};
        for (std::size_t q = 0; q < queue.size(); ++q) {
            const auto entry = queue[q];
            const std::string& sid = rows[entry.index].spanId;
            if (!seen.insert(sid).second) continue;
            entries.push_back(entry);
            if (const auto it = tree.children.find(sid); it != tree.children.end()) {
                for (std::size_t child : it->second) queue.push_back({child, entry.depth + 1});
            }
        }
    }

    std::unordered_set<std::string> errorPath;
    if (errorsOnly) {
        for (const auto& entry : entries) {
            if (statusCode(rows[entry.index]) != "ERROR") continue;
            std::optional<std::size_t> cur = entry.index;
            while (cur && errorPath.insert(rows[*cur].spanId).second) {
                const std::string parent = parentSpanId(rows[*cur]);
                const auto it = parent.empty() ? tree.byId.end() : tree.byId.find(parent);
                cur = it == tree.byId.end() ? std::nullopt : std::optional<std::size_t>(it->second);
            }
        }
    }

    std::vector<OrderedSpan> filtered;
    for (const auto& entry : entries) {
        if (entry.depth > depthLimit) continue;
        if (!nameFilter.empty() && spanName(rows[entry.index]).find(nameFilter) == std::string::npos) continue;
        if (errorsOnly && !errorPath.contains(rows[entry.index].spanId)) continue;
        filtered.push_back(entry);
    }

    const bool limited = filtered.size() > static_cast<std::size_t>(limit);
    const std::size_t take = std::min(filtered.size(), static_cast<std::size_t>(limit));
    Json nodes = Json::array();
    for (std::size_t i = 0; i < take; ++i) {
        const auto& entry = filtered[i];
        const auto& row = rows[entry.index];
        const bool mergeContent = includeContent && row.spanId == focusSpanId;
        Json record = mergeContent ? recombineRecord(row.metadata, row.content) : row.metadata;
        nodes.push_back(Json{{"depth", entry.depth}, {"record", std::move(record)}});
    }

    Json out = flagsJson(run, rows, tree.incomplete);
    out["run"] = publicRunRecord(run);
    out["nodes"] = std::move(nodes);
    out["next_cursor"] = nullptr;
    out["limited"] = limited;
    return out;
}

struct LogEntry {
    std::string id;
    std::string spanId;
    std::string spanName;
    double timeMs = 0.0;
    std::string name;
    std::optional<std::string> level;
    std::optional<std::string> source;
    Json attributes;
};

bool parseLogCursor(const std::string& cursor, double& timeMs, std::string& id) {
    const auto sep = cursor.find('\x1f');
    if (sep == std::string::npos || sep == 0 || sep + 1 >= cursor.size()) return false;
    const Json parsed = Json::parse(cursor.substr(0, sep), nullptr, false);
    if (!parsed.is_number()) return false;
    timeMs = parsed.get<double>();
    id = cursor.substr(sep + 1);
    return true;
}

std::string encodeLogCursor(const LogEntry& entry) {
    return Json(entry.timeMs).dump() + "\x1f" + entry.id;
}

Json handleLogs(sqlite3* db, const std::string& userId, const Json& input) {
    const int limit = boundedInt(input, "limit", kDefaultLogLimit, 1, kMaxLogLimit);
    const bool includeContent = boolOf(input, "include_content", false);
    const bool newest = boolOf(input, "newest", false);
    const std::string spanFilter = strOf(input, "span_id");
    const std::string levelFilter = strOf(input, "level");
    const std::string sourceFilter = strOf(input, "source");
    const auto sinceMs = optDouble(input, "since_ms");
    const auto untilMs = optDouble(input, "until_ms");
    const std::string cursor = strOf(input, "cursor");

    double cursorTime = 0.0;
    std::string cursorId;
    const bool hasCursor = !cursor.empty() && parseLogCursor(cursor, cursorTime, cursorId);

    const RunRow run = resolveRun(db, userId, strOf(input, "id"));
    const std::vector<SpanRow> rows = scopeSpans(run, loadSpans(db, userId, run, includeContent));

    std::vector<LogEntry> logs;
    for (const auto& row : rows) {
        if (!spanFilter.empty() && row.spanId != spanFilter) continue;
        const Json record = includeContent ? recombineRecord(row.metadata, row.content) : row.metadata;
        if (!record.contains("events") || !record["events"].is_array()) continue;
        const std::string sname = strOf(record, "name");
        const auto& events = record["events"];
        for (std::size_t idx = 0; idx < events.size(); ++idx) {
            const auto& ev = events[idx];
            if (!ev.is_object()) continue;
            const Json attrs = ev.contains("attributes") && ev["attributes"].is_object() ? ev["attributes"] : Json::object();
            std::string level = strOf(attrs, "log.level");
            if (level.empty()) level = strOf(attrs, "level");
            std::string source = strOf(attrs, "log.source");
            if (source.empty()) source = strOf(attrs, "source");

            LogEntry entry;
            const std::string evId = strOf(ev, "id");
            entry.id = row.spanId + ":" + (evId.empty() ? std::to_string(idx) : evId);
            entry.spanId = row.spanId;
            entry.spanName = sname;
            entry.timeMs = numberOf(ev, "time_ms", 0.0);
            entry.name = strOf(ev, "name").substr(0, 200);
            if (!level.empty()) entry.level = std::move(level);
            if (!source.empty()) entry.source = std::move(source);
            entry.attributes = attrs;

            if (!levelFilter.empty() && entry.level != levelFilter) continue;
            if (!sourceFilter.empty() && entry.source != sourceFilter) continue;
            if (sinceMs && entry.timeMs < *sinceMs) continue;
            if (untilMs && entry.timeMs > *untilMs) continue;
            if (hasCursor && (entry.timeMs < cursorTime || (entry.timeMs == cursorTime && entry.id <= cursorId))) continue;
            logs.push_back(std::move(entry));
        }
    }

    std::sort(logs.begin(), logs.end(), [](const LogEntry& a, const LogEntry& b) {
        if (a.timeMs != b.timeMs) return a.timeMs < b.timeMs;
        return a.id < b.id;
    });

    const std::size_t count = static_cast<std::size_t>(limit);
    std::size_t begin = 0;
    std::size_t end = std::min(logs.size(), count);
    if (newest && logs.size() > count) {
        begin = logs.size() - count;
        end = logs.size();
    }

    Json outLogs = Json::array();
    for (std::size_t i = begin; i < end; ++i) {
        const auto& e = logs[i];
        outLogs.push_back(Json{{"id", e.id},
                               {"span_id", e.spanId},
                               {"span_name", e.spanName},
                               {"time_ms", e.timeMs},
                               {"name", e.name},
                               {"level", e.level ? Json(*e.level) : Json(nullptr)},
                               {"source", e.source ? Json(*e.source) : Json(nullptr)},
                               {"attributes", e.attributes}});
    }

    const bool hasMore = !newest && logs.size() > count && end > begin;
    Json out = flagsJson(run, rows, false);
    out["run"] = publicRunRecord(run);
    out["logs"] = std::move(outLogs);
    out["next_cursor"] = hasMore ? Json(encodeLogCursor(logs[end - 1])) : Json(nullptr);
    out["limited"] = newest && logs.size() > count;
    return out;
}

} // namespace

bool serves(std::string_view procedure) noexcept {
    return procedure == "runs.list" || procedure == "runs.get" || procedure == "runs.trace" || procedure == "runs.logs";
}

Json run(sqlite3* db, const std::string& userId, std::string_view procedure, const Json& input) {
    if (procedure == "runs.list") return handleList(db, userId, input);
    if (procedure == "runs.get") return handleGet(db, userId, input);
    if (procedure == "runs.trace") return handleTrace(db, userId, input);
    if (procedure == "runs.logs") return handleLogs(db, userId, input);
    throw store::refuse(ErrorCode::Unsupported, "unknown run trace procedure " + std::string(procedure), {{"capability", nullptr}});
}

} // namespace nodetool::daemon::server::runtraces
