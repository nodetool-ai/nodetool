#include "nodetool/daemon/generic_ops.h"

#include "facade_util.h"

#include "nodetool/daemon/document_versions.h"
#include "nodetool/daemon/transport.h"
#include "nodetool/daemon/wire/paths.h"

#include <nodetool/documents/document_writer.h>
#include <nodetool/documents/documents.h>
#include <nodetool/documents/sketch_file.h>

#include <algorithm>
#include <array>
#include <atomic>
#include <cctype>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <exception>
#include <filesystem>
#include <fstream>
#include <optional>
#include <set>
#include <sstream>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

namespace nodetool::daemon {
namespace {

namespace fs = std::filesystem;
using Json = nlohmann::json;
using Ordered = nlohmann::ordered_json;
using namespace documents;

constexpr std::string_view kToolRulesKey = "tool_approval_rules";
constexpr std::string_view kToolRulesDescription = "Tools that run in chat without asking";
constexpr std::size_t kMaxRuleKeyLength = 256;

std::string isoOfMs(std::int64_t ms) {
    using namespace std::chrono;
    const sys_time<milliseconds> at{milliseconds(ms)};
    const auto day = floor<days>(at);
    const year_month_day date{day};
    const hh_mm_ss<milliseconds> time{at - day};
    std::array<char, 40> text{};
    (void)std::snprintf(text.data(), text.size(), "%04d-%02u-%02uT%02d:%02d:%02d.%03dZ", static_cast<int>(date.year()),
                        static_cast<unsigned>(date.month()), static_cast<unsigned>(date.day()),
                        static_cast<int>(time.hours().count()), static_cast<int>(time.minutes().count()),
                        static_cast<int>(time.seconds().count()), static_cast<int>(time.subseconds().count()));
    return text.data();
}

std::int64_t nowMs() {
    return std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::system_clock::now().time_since_epoch())
        .count();
}

std::string nowIso() { return isoOfMs(nowMs()); }

std::int64_t msOfIso(const std::string& text) {
    using namespace std::chrono;
    int y = 0;
    unsigned mo = 0;
    unsigned d = 0;
    int h = 0;
    int mi = 0;
    int sec = 0;
    int millis = 0;
    // NOLINTNEXTLINE(cert-err34-c,bugprone-unchecked-string-to-number-conversion): field count checked
    if (std::sscanf(text.c_str(), "%4d-%2u-%2uT%2d:%2d:%2d.%3dZ", &y, &mo, &d, &h, &mi, &sec, &millis) != 7) return -1;
    const year_month_day date{year(y), month(mo), day(d)};
    if (!date.ok()) return -1;
    const sys_time<milliseconds> at = sys_time<milliseconds>{sys_days(date)} + hours(h) + minutes(mi) + seconds(sec) + milliseconds(millis);
    return at.time_since_epoch().count();
}

std::string nextIsoAfter(const std::string& previous) {
    const std::int64_t now = nowMs();
    const std::int64_t prev = msOfIso(previous);
    return isoOfMs(prev >= now ? prev + 1 : now);
}

std::string jsonString(const Json& obj, std::string_view key, std::string fallback = {}) {
    if (!obj.is_object()) return fallback;
    const auto it = obj.find(key);
    return (it != obj.end() && it->is_string()) ? it->get<std::string>() : std::move(fallback);
}

std::string answeredProject(std::string_view userId, const std::string& projectId) {
    if (projectId.empty() || projectId == "default") return "personal:" + std::string(userId);
    return projectId;
}

bool isHex12Lower(std::string_view value) noexcept {
    if (value.size() != 12) return false;
    for (const char c : value) {
        if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'))) return false;
    }
    return true;
}

bool isHex32Lower(std::string_view value) noexcept {
    if (value.size() != 32) return false;
    for (const char c : value) {
        if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'))) return false;
    }
    return true;
}

std::string lowerAscii(std::string_view text) {
    std::string out(text);
    std::transform(out.begin(), out.end(), out.begin(),
                   [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
    return out;
}

std::optional<fs::path> safeRelativeKeyPath(const std::string& key) {
    if (key.empty() || key.front() == '/' || key.find('\\') != std::string::npos || key.find('\0') != std::string::npos) {
        return std::nullopt;
    }
    fs::path out;
    std::size_t start = 0;
    while (start <= key.size()) {
        const std::size_t slash = std::min(key.find('/', start), key.size());
        const std::string part = key.substr(start, slash - start);
        if (part.empty() || part == "." || part == "..") return std::nullopt;
        out /= wire::pathFromUtf8(part);
        start = slash + 1;
    }
    return out;
}

bool isUnsupportedGenericError(const Error& err) noexcept {
    return err.code == Errc::Unsupported &&
           (err.subject == wire::capability::kStoreGeneric || err.subject == wire::capability::kRowsReplaceRefs);
}

void discardStageHandleQuietly(const std::shared_ptr<Client>& client, std::string handle) {
    if (!client || handle.empty()) return;
    (void)client->call("assets.discard", {{"handle", std::move(handle)}}, {}, {Priority::Background, {}})
        .forward([](const Result<Reply>&) {});
}

Ordered parseRowJsonField(const Json& row, std::string_view key, Ordered fallback) {
    if (!row.is_object()) return fallback;
    const auto it = row.find(key);
    if (it == row.end() || it->is_null()) return fallback;
    if (it->is_string()) {
        Ordered parsed = Ordered::parse(it->get_ref<const std::string&>(), nullptr, false);
        return parsed.is_discarded() ? fallback : parsed;
    }
    return *it;
}

Json loadColumnsFor(DocumentKind kind) {
    switch (kind) {
    case DocumentKind::Script:
        return Json::array({"id", "user_id", "project_id", "name", "document", "timeline_id", "storyboard_id",
                            "created_at", "updated_at"});
    case DocumentKind::Storyboard:
        return Json::array({"id", "user_id", "project_id", "name", "document", "timeline_id", "revision",
                            "created_at", "updated_at"});
    case DocumentKind::ImageDocument:
        return Json::array({"id", "user_id", "project_id", "workflow_id", "name", "width", "height", "background_color",
                            "document", "thumbnail_asset_id", "revision", "created_at", "updated_at"});
    case DocumentKind::Timeline:
        return Json::array({"id", "user_id", "project_id", "workflow_id", "name", "fps", "width", "height",
                            "duration_ms", "document", "revision", "schema_version", "created_at", "updated_at"});
    case DocumentKind::JsScript:
        return Json::array({"id", "user_id", "project_id", "name", "document", "created_at", "updated_at"});
    case DocumentKind::Application:
        return Json::array({"id", "user_id", "project_id", "name", "description", "document", "created_at", "updated_at"});
    case DocumentKind::Workflow:
        return Json::array({"id", "user_id", "name", "tool_name", "description", "tags", "thumbnail", "thumbnail_url",
                            "graph", "settings", "package_name", "path", "run_mode", "workspace_id", "project_id",
                            "html_app", "app_doc", "receive_clipboard", "access", "file_path", "file_hash",
                            "file_error", "last_writer_instance", "schema_version", "created_at", "updated_at"});
    }
    return Json::array({"id"});
}

Revision revisionOfRow(DocumentKind kind, const Json& row) {
    Revision rev;
    rev.updatedAt = jsonString(row, "updated_at");
    if (kind == DocumentKind::Timeline || kind == DocumentKind::Workflow) {
        if (const auto sv = row.find("schema_version"); sv != row.end() && sv->is_number_integer()) {
            rev.schemaVersion = sv->get<int>();
        }
    }
    return rev;
}

std::string emptySketchJson(const Json& body, const std::string& now) {
    const std::string layer = transport::randomHex32();
    Json canvas = Json::object();
    if (body.contains("width") && body["width"].is_number()) canvas["width"] = body["width"];
    if (body.contains("height") && body["height"].is_number()) canvas["height"] = body["height"];
    if (body.contains("backgroundColor") && body["backgroundColor"].is_string()) {
        canvas["backgroundColor"] = body["backgroundColor"];
    }
    Json bounds = {{"x", 0}, {"y", 0}};
    if (body.contains("width") && body["width"].is_number()) bounds["width"] = body["width"];
    if (body.contains("height") && body["height"].is_number()) bounds["height"] = body["height"];
    Json firstLayer = {
        {"id", layer},
        {"name", "Layer 1"},
        {"type", "raster"},
        {"visible", true},
        {"opacity", 1},
        {"locked", false},
        {"alphaLock", false},
        {"blendMode", "normal"},
        {"data", nullptr},
        {"transform", {{"x", 0}, {"y", 0}}},
        {"contentBounds", std::move(bounds)},
        {"effects", Json::array()},
    };
    Json sketch = {
        {"version", 3},
        {"canvas", std::move(canvas)},
        {"layers", Json::array({std::move(firstLayer)})},
        {"activeLayerId", layer},
        {"maskLayerId", nullptr},
        {"activeTool", "brush"},
        {"viewport", {{"zoom", 1}, {"pan", {{"x", 0}, {"y", 0}}}}},
        {"history", Json::array()},
        {"historyIndex", -1},
        {"metadata", {{"createdAt", now}, {"updatedAt", now}}},
    };
    return Json{{"sketch", std::move(sketch)}, {"layerBindings", Json::array()}}.dump();
}

std::string emptyStoryboardJson() {
    return Json{
        {"screenplay", nullptr},
        {"shots", Json::array()},
        {"brief", ""},
        {"style", ""},
        {"entityIds", Json::array()},
        {"aspectRatio", "16:9"},
        {"setupStage", "done"},
        {"genre", ""},
        {"directorModel", nullptr},
        {"imageModel", nullptr},
        {"videoModel", nullptr},
    }
        .dump();
}

std::int64_t clipsDurationMs(const Json& doc) {
    double end = 0.0;
    if (const auto clips = doc.find("clips"); clips != doc.end() && clips->is_array()) {
        for (const auto& clip : *clips) {
            if (!clip.is_object()) continue;
            const double start = clip.contains("startMs") && clip["startMs"].is_number() ? clip["startMs"].get<double>() : 0.0;
            const double dur = clip.contains("durationMs") && clip["durationMs"].is_number() ? clip["durationMs"].get<double>() : 0.0;
            if (std::isfinite(start + dur)) end = std::max(end, start + dur);
        }
    }
    return static_cast<std::int64_t>(std::llround(end));
}

Json extractRowsArray(const Json& payload) {
    if (payload.is_array()) return payload;
    if (payload.is_object()) {
        for (const char* key : {"rows", "projects", "settings", "assets", "versions"}) {
            if (const auto it = payload.find(key); it != payload.end() && it->is_array()) return *it;
        }
    }
    return Json::array();
}

Result<std::optional<fs::path>> extractProjectFolder(const Json& proj) {
    if (!proj.is_object()) return std::optional<fs::path>();
    if (const auto fIt = proj.find("folder"); fIt != proj.end() && fIt->is_object()) {
        const std::string rawPath = jsonString(*fIt, "path");
        if (rawPath.empty()) return std::optional<fs::path>();
        if (!fIt->value("is_accessible", false)) {
            return Error{Errc::NotFound, "the folder of the project is not available: " + rawPath, "folder"};
        }
        if (!wire::pathFromUtf8(rawPath).is_absolute()) return std::optional<fs::path>();
        return std::optional<fs::path>(wire::pathFromUtf8(rawPath));
    }
    if (!jsonString(proj, "workspace_id").empty()) {
        return Error{Errc::NotFound, "the folder of the project is not available: workspace row missing", "folder"};
    }
    return std::optional<fs::path>();
}

// Resolves a project's local folder (handling "personal:<userId>" UUID lookup).
// Invokes `done` on the IO thread with `Result<std::pair<std::string, std::optional<fs::path>>>`
// (`{resolvedProjectRowId, optionalFolderPath}`).
void resolveProjectFolderAsync(const std::shared_ptr<Client>& client, std::string projectId,
                               std::function<void(Result<std::pair<std::string, std::optional<fs::path>>>)> done) {
    const std::string personalId = "personal:" + std::string(client->userId());
    (void)client->call("rows.get", {{"kind", "project"}, {"id", projectId}}, {}, {Priority::Interactive, {}})
        .forward([client, projectId, personalId, done = std::move(done)](Result<Reply> reply) mutable {
            if (!reply) {
                done(reply.error());
                return;
            }
            const Json proj = Json::parse(detail::textOf(reply.value().payload), nullptr, false);
            if (proj.is_discarded()) {
                done(Error{Errc::Corrupt, "rows.get project reply is not valid JSON", {}});
                return;
            }
            if (proj.is_null() && projectId == personalId) {
                (void)client->call("rows.list", {{"kind", "project"}}, {}, {Priority::Interactive, {}})
                    .forward([done = std::move(done)](Result<Reply> listReply) mutable {
                        if (!listReply) {
                            done(listReply.error());
                            return;
                        }
                        const Json body = Json::parse(detail::textOf(listReply.value().payload), nullptr, false);
                        if (body.is_discarded()) {
                            done(Error{Errc::Corrupt, "rows.list project reply is not valid JSON", {}});
                            return;
                        }
                        for (const auto& item : extractRowsArray(body)) {
                            if (item.is_object() && jsonString(item, "kind") == "personal") {
                                auto folder = extractProjectFolder(item);
                                if (!folder) {
                                    done(folder.error());
                                    return;
                                }
                                done(std::pair{jsonString(item, "id"), std::move(folder).value()});
                                return;
                            }
                        }
                        done(std::pair{std::string(), std::optional<fs::path>()});
                    });
                return;
            }
            if (proj.is_null()) {
                done(std::pair{std::string(), std::optional<fs::path>()});
                return;
            }
            auto folder = extractProjectFolder(proj);
            if (!folder) {
                done(folder.error());
                return;
            }
            done(std::pair{jsonString(proj, "id"), std::move(folder).value()});
        });
}

// ---- Settings generic operations over `setting` rows ----

std::vector<std::string> parseRuleKeys(const std::string& raw) {
    if (raw.empty() || raw.starts_with("\xEF\xBB\xBF")) return {};
    const Json parsed = Json::parse(raw, nullptr, false);
    if (parsed.is_discarded() || !parsed.is_array()) return {};
    std::vector<std::string> keys;
    for (const auto& item : parsed) {
        if (!item.is_string()) continue;
        const std::string& k = item.get_ref<const std::string&>();
        if (k.empty() || k.size() > kMaxRuleKeyLength) continue;
        if (std::find(keys.begin(), keys.end(), k) == keys.end()) keys.push_back(k);
    }
    return keys;
}

std::string stringifySettingValue(const Json& val) {
    if (val.is_string()) return val.get<std::string>();
    if (val.is_boolean()) return val.get<bool>() ? "true" : "false";
    if (val.is_number()) return val.dump();
    if (val.is_null()) return {};
    if (val.is_array()) {
        std::string out;
        for (std::size_t i = 0; i < val.size(); ++i) {
            if (i > 0) out.push_back(',');
            out += stringifySettingValue(val[i]);
        }
        return out;
    }
    return "[object Object]";
}

Op<RowsWriteReply> rowsWriteRaw(const RawClientAdapter& adapter, RowsWriteRequest request, CallOptions options) {
    Json body = Json::object();
    Json params = Json::object();
    if (!request.mutationId.empty()) {
        body["mutationId"] = request.mutationId;
        params["mutationId"] = request.mutationId;
    }
    if (!request.writerId.empty()) body["writerId"] = std::move(request.writerId);
    if (!request.ops.is_null() && !request.ops.empty()) body["ops"] = std::move(request.ops);
    if (!request.files.is_null() && !request.files.empty()) body["files"] = std::move(request.files);
    if (!request.events.is_null() && !request.events.empty()) body["events"] = std::move(request.events);

    Completion<RowsWriteReply> out;
    auto op = out.operation();
    documents::detail::link(
        adapter.call("rows.write", std::move(params), detail::bytesOf(body.dump()), std::move(options)), out,
        [](Result<Reply> reply, const Completion<RowsWriteReply>& done) {
            if (!reply) {
                done.complete(reply.error());
                return;
            }
            RowsWriteReply parsed;
            const Reply& value = reply.value();
            if (value.result.is_object()) parsed.replayed = value.result.value("replayed", false);
            const std::string text = detail::textOf(value.payload);
            if (!text.empty()) {
                const Json json = Json::parse(text, nullptr, false);
                if (json.is_discarded() || !json.is_object()) {
                    done.complete(Error{Errc::Corrupt, "rows.write payload is not a JSON object", {}});
                    return;
                }
                if (const auto it = json.find("results"); it != json.end() && it->is_array()) {
                    parsed.results = *it;
                }
            }
            done.complete(std::move(parsed));
        });
    return op;
}

Op<Bytes> listAllSettingsRows(const RawClientAdapter& adapter, Priority priority,
                              std::function<Result<Bytes>(const Json& rows)> transform) {
    CallOptions opts;
    opts.priority = priority;
    opts.requireCapabilities = {std::string(wire::capability::kStoreGeneric)};
    return detail::mapReply<Bytes>(
        adapter.call("rows.list",
                     {{"kind", "setting"},
                      {"where", Json::array()},
                      {"limit", 1000},
                      {"columns", Json::array({"id", "key", "value", "description", "updated_at"})}},
                     {}, std::move(opts)),
        [transform = std::move(transform)](const Reply& reply) -> Result<Bytes> {
            const Json parsed = Json::parse(detail::textOf(reply.payload), nullptr, false);
            if (parsed.is_discarded()) return Error{Errc::Corrupt, "rows.list setting reply is not valid JSON", {}};
            return transform(extractRowsArray(parsed));
        });
}

Op<Bytes> settingsGetGeneric(const RawClientAdapter& adapter, const Json& input, Priority priority) {
    const auto keysIt = input.find("keys");
    if (keysIt == input.end() || !keysIt->is_array()) {
        return detail::failedOp<Bytes>(Error{Errc::Invalid, "settings.get needs a keys array", "keys"});
    }
    std::vector<std::string> wanted;
    for (const auto& k : *keysIt) {
        if (!k.is_string()) return detail::failedOp<Bytes>(Error{Errc::Invalid, "settings.get keys must be strings", "keys"});
        wanted.push_back(k.get<std::string>());
    }
    return listAllSettingsRows(adapter, priority, [wanted = std::move(wanted)](const Json& rows) -> Result<Bytes> {
        Json map = Json::object();
        for (const auto& row : rows) {
            if (!row.is_object()) continue;
            const std::string k = jsonString(row, "key");
            if (k.empty()) continue;
            if (std::find(wanted.begin(), wanted.end(), k) != wanted.end()) {
                map[k] = row.contains("value") ? row["value"] : Json(nullptr);
            }
        }
        return detail::bytesOf(Json{{"settings", std::move(map)}}.dump());
    });
}

Op<Bytes> settingsListGeneric(const RawClientAdapter& adapter, Priority priority) {
    return listAllSettingsRows(adapter, priority, [](const Json& rows) -> Result<Bytes> {
        Json out = Json::array();
        for (const auto& row : rows) {
            if (!row.is_object()) continue;
            const std::string k = jsonString(row, "key");
            if (k.empty()) continue;
            out.push_back({{"package_name", ""},
                           {"env_var", k},
                           {"group", ""},
                           {"description", jsonString(row, "description")},
                           {"enum", nullptr},
                           {"value", row.contains("value") ? row["value"] : Json(nullptr)},
                           {"is_secret", false}});
        }
        return detail::bytesOf(Json{{"settings", std::move(out)}}.dump());
    });
}

Op<Bytes> settingsUpdateGeneric(const RawClientAdapter& adapter, const Json& input, Priority priority) {
    const auto mapIt = input.find("settings");
    if (mapIt == input.end() || !mapIt->is_object()) {
        return detail::failedOp<Bytes>(Error{Errc::Invalid, "settings.update needs a settings object", "settings"});
    }
    const Json updates = *mapIt;
    if (updates.empty()) {
        Completion<Bytes> done;
        auto op = done.operation();
        done.complete(detail::bytesOf(Json{{"updated", Json::array()}}.dump()));
        return op;
    }
    Completion<Bytes> done;
    auto op = done.operation();
    CallOptions listOpts;
    listOpts.priority = priority;
    listOpts.requireCapabilities = {std::string(wire::capability::kStoreGeneric)};
    documents::detail::link(
        adapter.call("rows.list",
                     {{"kind", "setting"},
                      {"where", Json::array()},
                      {"limit", 1000},
                      {"columns", Json::array({"id", "key", "description", "updated_at"})}},
                     {}, std::move(listOpts)),
        done, [adapter, updates, priority](Result<Reply> listed, const Completion<Bytes>& out) {
            if (!listed) {
                out.complete(listed.error());
                return;
            }
            const Json parsed = Json::parse(detail::textOf(listed.value().payload), nullptr, false);
            if (parsed.is_discarded()) {
                out.complete(Error{Errc::Corrupt, "rows.list setting reply is not valid JSON", {}});
                return;
            }
            std::map<std::string, Json> existingByKey;
            for (const auto& row : extractRowsArray(parsed)) {
                if (row.is_object()) {
                    const std::string k = jsonString(row, "key");
                    if (!k.empty()) existingByKey[k] = row;
                }
            }
            const std::string now = nowIso();
            RowsWriteRequest req;
            req.mutationId = transport::randomHex32();
            req.ops = Json::array();
            req.events = Json::array();
            Json updatedKeys = Json::array();
            for (const auto& [k, v] : updates.items()) {
                updatedKeys.push_back(k);
                const std::string strVal = stringifySettingValue(v);
                if (const auto it = existingByKey.find(k); it != existingByKey.end()) {
                    const std::string rowId = jsonString(it->second, "id");
                    const std::string baseAt = jsonString(it->second, "updated_at");
                    const std::string nextAt = nextIsoAfter(baseAt);
                    Json set = {{"value", strVal}, {"updated_at", nextAt}};
                    if (it->second.contains("description") && it->second["description"].is_null()) {
                        set["description"] = "";
                    }
                    req.ops.push_back({{"patch", "setting"},
                                       {"id", rowId},
                                       {"expect", {{"updated_at", baseAt}}},
                                       {"set", std::move(set)}});
                } else {
                    req.ops.push_back({{"put", "setting"},
                                       {"values",
                                        {{"id", transport::randomHex32()},
                                         {"user_id", adapter.userId},
                                         {"key", k},
                                         {"value", strVal},
                                         {"description", ""},
                                         {"created_at", now},
                                         {"updated_at", now}}}});
                }
                req.events.push_back({{"kind", "setting"}, {"id", k}, {"change", "updated"}});
            }
            CallOptions wOpts;
            wOpts.priority = priority;
            wOpts.requireCapabilities = {std::string(wire::capability::kStoreGeneric)};
            documents::detail::link(
                rowsWriteRaw(adapter, std::move(req), std::move(wOpts)), out,
                [updatedKeys = std::move(updatedKeys)](Result<RowsWriteReply> written, const Completion<Bytes>& last) {
                    if (!written) last.complete(written.error());
                    else last.complete(detail::bytesOf(Json{{"updated", updatedKeys}}.dump()));
                });
        });
    return op;
}

Op<Bytes> settingsDeleteGeneric(const RawClientAdapter& adapter, const Json& input, Priority priority) {
    const std::string key = jsonString(input, "key");
    if (key.empty()) {
        return detail::failedOp<Bytes>(Error{Errc::Invalid, "settings.delete needs a key", "key"});
    }
    Completion<Bytes> done;
    auto op = done.operation();
    CallOptions listOpts;
    listOpts.priority = priority;
    listOpts.requireCapabilities = {std::string(wire::capability::kStoreGeneric)};
    documents::detail::link(
        adapter.call("rows.list",
                     {{"kind", "setting"},
                      {"where", Json::array({{{"column", "key"}, {"op", "="}, {"value", key}}})},
                      {"limit", 1},
                      {"columns", Json::array({"id", "key", "updated_at"})}},
                     {}, std::move(listOpts)),
        done, [adapter, key, priority](Result<Reply> listed, const Completion<Bytes>& out) {
            if (!listed) {
                out.complete(listed.error());
                return;
            }
            const Json parsed = Json::parse(detail::textOf(listed.value().payload), nullptr, false);
            const Json rows = extractRowsArray(parsed);
            if (rows.empty() || !rows[0].is_object()) {
                out.complete(detail::bytesOf(Json{{"deleted", false}}.dump()));
                return;
            }
            RowsWriteRequest req;
            req.mutationId = transport::randomHex32();
            req.ops = Json::array({{{"delete", "setting"},
                                    {"id", jsonString(rows[0], "id")},
                                    {"expect", {{"updated_at", jsonString(rows[0], "updated_at")}}}}});
            req.events = Json::array({{{"kind", "setting"}, {"id", key}, {"change", "deleted"}}});
            CallOptions wOpts;
            wOpts.priority = priority;
            wOpts.requireCapabilities = {std::string(wire::capability::kStoreGeneric)};
            documents::detail::link(rowsWriteRaw(adapter, std::move(req), std::move(wOpts)), out,
                                    [](Result<RowsWriteReply> written, const Completion<Bytes>& last) {
                                        if (!written) last.complete(written.error());
                                        else last.complete(detail::bytesOf(Json{{"deleted", true}}.dump()));
                                    });
        });
    return op;
}

Op<Bytes> settingsToolRulesGeneric(const RawClientAdapter& adapter, Priority priority) {
    return listAllSettingsRows(adapter, priority, [](const Json& rows) -> Result<Bytes> {
        std::vector<std::string> keys;
        for (const auto& row : rows) {
            if (row.is_object() && jsonString(row, "key") == kToolRulesKey) {
                keys = parseRuleKeys(jsonString(row, "value"));
                break;
            }
        }
        return detail::bytesOf(Json{{"alwaysAllow", keys}}.dump());
    });
}

Op<Bytes> settingsSetToolRuleGeneric(const RawClientAdapter& adapter, const Json& input, Priority priority) {
    const std::string name = jsonString(input, "name");
    const std::string rule = jsonString(input, "rule");
    if (name.empty() || name.size() > kMaxRuleKeyLength || (rule != "always_allow" && rule != "ask")) {
        return detail::failedOp<Bytes>(Error{Errc::Invalid, "settings.setToolRule needs name and rule (always_allow|ask)", "rule"});
    }
    Completion<Bytes> done;
    auto op = done.operation();
    CallOptions listOpts;
    listOpts.priority = priority;
    listOpts.requireCapabilities = {std::string(wire::capability::kStoreGeneric)};
    documents::detail::link(
        adapter.call("rows.list",
                     {{"kind", "setting"},
                      {"where", Json::array({{{"column", "key"}, {"op", "="}, {"value", std::string(kToolRulesKey)}}})},
                      {"limit", 1},
                      {"columns", Json::array({"id", "key", "value", "updated_at"})}},
                     {}, std::move(listOpts)),
        done, [adapter, name, rule, priority](Result<Reply> listed, const Completion<Bytes>& out) {
            if (!listed) {
                out.complete(listed.error());
                return;
            }
            const Json parsed = Json::parse(detail::textOf(listed.value().payload), nullptr, false);
            const Json rows = extractRowsArray(parsed);
            std::vector<std::string> keys;
            std::string existingId;
            std::string existingUpdated;
            if (!rows.empty() && rows[0].is_object()) {
                existingId = jsonString(rows[0], "id");
                existingUpdated = jsonString(rows[0], "updated_at");
                keys = parseRuleKeys(jsonString(rows[0], "value"));
            }
            if (rule == "always_allow") {
                if (std::find(keys.begin(), keys.end(), name) == keys.end()) keys.push_back(name);
            } else {
                std::erase(keys, name);
            }
            std::sort(keys.begin(), keys.end());
            const std::string serialized = Json(keys).dump();
            const std::string now = nowIso();
            RowsWriteRequest req;
            req.mutationId = transport::randomHex32();
            if (!existingId.empty()) {
                req.ops = Json::array({{{"patch", "setting"},
                                        {"id", existingId},
                                        {"expect", {{"updated_at", existingUpdated}}},
                                        {"set",
                                         {{"value", serialized},
                                          {"description", std::string(kToolRulesDescription)},
                                          {"updated_at", nextIsoAfter(existingUpdated)}}}}});
            } else {
                req.ops = Json::array({{{"put", "setting"},
                                        {"values",
                                         {{"id", transport::randomHex32()},
                                          {"user_id", adapter.userId},
                                          {"key", std::string(kToolRulesKey)},
                                          {"value", serialized},
                                          {"description", std::string(kToolRulesDescription)},
                                          {"created_at", now},
                                          {"updated_at", now}}}}});
            }
            req.events = Json::array({{{"kind", "setting"}, {"id", std::string(kToolRulesKey)}, {"change", "updated"}}});
            CallOptions wOpts;
            wOpts.priority = priority;
            wOpts.requireCapabilities = {std::string(wire::capability::kStoreGeneric)};
            documents::detail::link(rowsWriteRaw(adapter, std::move(req), std::move(wOpts)), out,
                                    [keys = std::move(keys)](Result<RowsWriteReply> written, const Completion<Bytes>& last) {
                                        if (!written) last.complete(written.error());
                                        else last.complete(detail::bytesOf(Json{{"alwaysAllow", keys}}.dump()));
                                    });
        });
    return op;
}

// ---- Generic document create state ----

// Thread-safe async coordinator for `documents.create` over `rows.write` + `replaceRefs` + project file staging.
// Accessed sequentially across async steps; holds shared_ptr to Client and Lane.
struct GenericCreateState : std::enable_shared_from_this<GenericCreateState> {
    std::shared_ptr<Client> client;
    std::shared_ptr<Lane> work;
    Completion<DocumentEnvelope> completion;
    DocumentKind kind = DocumentKind::Script;
    const DocumentFileSpec* spec = nullptr;

    std::string id;
    std::string projectId;
    std::string resolvedProjectRowId;
    std::string name;
    std::string now;
    std::string updatedAt;
    Json values = Json::object();
    ProjectFileData fileData;
    std::string refSourceJson;
    std::optional<fs::path> folderPath;
    std::string filePath;
    fs::path relKeyPath;
    std::set<std::string> recordedPathsLower;

    void start() {
        auto self = shared_from_this();
        resolveProjectFolderAsync(client, projectId, [self](Result<std::pair<std::string, std::optional<fs::path>>> res) {
            if (!res) {
                self->completion.complete(res.error());
                return;
            }
            self->resolvedProjectRowId = std::move(res.value().first);
            self->folderPath = std::move(res.value().second);
            if (!self->folderPath.has_value() || self->spec == nullptr) {
                self->submitWrite(Json::array(), {});
                return;
            }
            // W3-7: Never commit row-only without the project file when a folder-backed create lacks a work lane.
            if (!self->work) {
                self->completion.complete(
                    Error{Errc::Internal, "folder-backed document create requires a work lane", "work"});
                return;
            }
            // Query recorded paths to avoid collision on create.
            if (self->client->supports(wire::capability::kSql)) {
                SqlQueryRequest q;
                const std::string uid(self->client->userId());
                const std::string tbl(self->spec->table);
                q.sql = "SELECT file_path FROM " + tbl + " WHERE user_id = ? AND file_path IS NOT NULL AND project_id = ?";
                q.params = Json::array({uid, self->projectId});
                (void)self->client->sqlQuery(std::move(q), {Priority::Interactive, {}})
                    .forward([self](Result<SqlQueryResult> qRes) {
                        if (qRes) {
                            for (const auto& r : qRes.value().rows) {
                                if (!r.empty() && r[0].is_string()) {
                                    self->recordedPathsLower.insert(lowerAscii(r[0].get_ref<const std::string&>()));
                                }
                            }
                        }
                        self->allocateAndStage();
                    });
                return;
            }
            self->allocateAndStage();
        });
    }

    void allocateAndStage() {
        auto self = shared_from_this();
        auto queued = work->post(Priority::Interactive, [self](std::stop_token stop) {
            if (stop.stop_requested()) {
                self->completion.complete(nodetool::detail::cancelled());
                return;
            }
            std::set<std::string> taken;
            std::error_code ec;
            const fs::path kindDir = *self->folderPath / wire::pathFromUtf8(self->spec->directory);
            for (fs::directory_iterator it(kindDir, ec), end; !ec && it != end; it.increment(ec)) {
                taken.insert(lowerAscii(wire::pathUtf8(it->path().filename())));
            }
            auto allocated = allocateDocumentFilePath(self->kind, self->name, taken, self->recordedPathsLower);
            if (!allocated) {
                self->completion.complete(allocated.error());
                return;
            }
            const auto rel = safeRelativeKeyPath(allocated.value());
            if (!rel) {
                self->completion.complete(Error{Errc::Invalid, "allocated file path is not safe", "file_path"});
                return;
            }
            self->filePath = std::move(allocated).value();
            self->relKeyPath = *rel;
            const std::string stageName = wire::pathUtf8(self->relKeyPath.filename());
            (void)self->client
                ->call("assets.stage",
                       {{"projectId", self->projectId},
                        {"name", stageName.empty() ? std::string("document.json") : stageName},
                        {"contentType", std::string(self->spec->contentType)}},
                       {}, {Priority::Interactive, {}})
                .forward([self](Result<Reply> stageReply) { self->onStaged(std::move(stageReply)); });
        });
        if (!queued) completion.complete(queued.error());
    }

    void onStaged(Result<Reply> stageReply) {
        if (!stageReply) {
            completion.complete(stageReply.error());
            return;
        }
        const std::string handle = jsonString(stageReply.value().result, "handle");
        const std::string stagePath = jsonString(stageReply.value().result, "path");
        if (handle.empty() || stagePath.empty()) {
            completion.complete(Error{Errc::Corrupt, "assets.stage returned no handle or path", {}});
            return;
        }
        auto self = shared_from_this();
        auto queued = work->post(Priority::Interactive, [self, handle, stagePath](std::stop_token stop) {
            if (stop.stop_requested()) {
                discardStageHandleQuietly(self->client, handle);
                self->completion.complete(nodetool::detail::cancelled());
                return;
            }
            auto formatted = formatDocumentProjectFile(self->kind, self->fileData);
            if (!formatted) {
                discardStageHandleQuietly(self->client, handle);
                self->completion.complete(formatted.error());
                return;
            }
            const std::string& bytes = formatted.value();
            {
                std::ofstream out(wire::pathFromUtf8(stagePath), std::ios::binary | std::ios::trunc);
                out.write(bytes.data(), static_cast<std::streamsize>(bytes.size()));
                out.flush();
                if (!out.good()) {
                    discardStageHandleQuietly(self->client, handle);
                    self->completion.complete(Error{Errc::Internal, "failed writing staged create file", stagePath});
                    return;
                }
            }
            self->values["file_path"] = self->filePath;
            self->values["file_hash"] = wire::sha256Hex(bytes);
            self->values["file_error"] = nullptr;
            const fs::path absTarget = *self->folderPath / self->relKeyPath;
            self->submitWrite(Json::array({{{"publish", wire::pathUtf8(absTarget)},
                                            {"staged", handle},
                                            {"expectHash", nullptr}}}),
                              handle);
        });
        if (!queued) {
            discardStageHandleQuietly(client, handle);
            completion.complete(queued.error());
        }
    }

    void submitWrite(Json files, std::string stagedHandle) {
        const std::vector<std::string> refs = documents::refsOf(refSourceJson);
        const std::string contentHash = wire::sha256Hex(refSourceJson);
        const std::string docType(spec != nullptr ? spec->refDocumentType : documents::saveKindName(kind));
        RowsWriteRequest req;
        req.mutationId = transport::randomHex32();
        req.ops = Json::array({
            {{"put", std::string(documents::documentKindName(kind))}, {"values", values}},
            {{"replaceRefs", docType},
             {"documentId", id},
             {"versionId", "current:" + contentHash},
             {"contentHash", contentHash},
             {"writtenAt", updatedAt},
             {"refs", refs},
             {"scopes", Json::array({"viewer", "editor"})}},
        });
        req.files = std::move(files);
        Json rev = {{"updatedAt", updatedAt}};
        if (kind == DocumentKind::Timeline || kind == DocumentKind::Workflow) rev["schemaVersion"] = 1;
        req.events = Json::array({{{"kind", std::string(documents::documentKindName(kind))},
                                   {"id", id},
                                   {"projectId", answeredProject(client->userId(), projectId)},
                                   {"change", "created"},
                                   {"revision", std::move(rev)}}});
        CallOptions opts;
        opts.priority = Priority::Interactive;
        opts.requireCapabilities = {std::string(wire::capability::kStoreGeneric),
                                    std::string(wire::capability::kRowsReplaceRefs)};
        auto self = shared_from_this();
        (void)rowsWrite(*client, std::move(req), std::move(opts))
            .forward([self, stagedHandle = std::move(stagedHandle)](Result<RowsWriteReply> reply) mutable {
                if (!reply) {
                    discardStageHandleQuietly(self->client, std::move(stagedHandle));
                    self->completion.complete(reply.error());
                    return;
                }
                if (!reply.value().results.is_array() || reply.value().results.empty() || !reply.value().results[0].is_object()) {
                    self->completion.complete(Error{Errc::Corrupt, "rows.write create returned no row", {}});
                    return;
                }
                const Json& row = reply.value().results[0];
                auto shaped = shapeLoadedDocumentRow(self->kind, self->client->userId(), row);
                if (!shaped) {
                    self->completion.complete(shaped.error());
                    return;
                }
                self->completion.complete(DocumentEnvelope{self->kind, self->id, revisionOfRow(self->kind, row),
                                                           detail::bytesOf(shaped.value().dump())});
            });
    }
};

// ---- Generic project & asset helpers ----

// T13 (v2): Tombstone + access_epochs + 28-table cascade for `projects.remove` over `sql.batch`
// (replaces removed `row_write_projects.cpp` while preserving tombstone, access_epochs, job cancel,
// and full project-owned table cleanup).
Op<Reply> projectRemoveGeneric(const std::shared_ptr<Client>& client, const Json& params) {
    const std::string id = jsonString(params, "id");
    if (id.empty()) return detail::failedOp<Reply>(Error{Errc::Invalid, "projects.remove needs an id", "id"});
    if (!client->supports(wire::capability::kSql)) {
        return detail::failedOp<Reply>(
            Error{Errc::Unsupported, "projects.remove requires sql.v1", std::string(wire::capability::kSql)});
    }
    Completion<Reply> done;
    auto op = done.operation();
    const RawClientAdapter adapter = makeRawAdapter(*client);
    auto rowOp = getRowGeneric(adapter, "project", id,
                               Json::array({"id", "kind", "deleted_at", "workspace_id", "updated_at"}),
                               {Priority::Interactive, {}});
    documents::detail::link(
        std::move(rowOp), done, [client, id](Result<Reply> got, const Completion<Reply>& out) {
            if (!got) {
                out.complete(got.error());
                return;
            }
            const Json row = Json::parse(detail::textOf(got.value().payload), nullptr, false);
            if (row.is_discarded() || row.is_null() || !row.is_object()) {
                out.complete(Error{Errc::NotFound, "Project not found", "id"});
                return;
            }
            if (jsonString(row, "kind") == "personal") {
                out.complete(Error{Errc::Invalid, "Personal cannot be deleted", "id"});
                return;
            }
            const std::string resolvedId = jsonString(row, "id", id);
            const bool alreadyTombstoned =
                row.contains("deleted_at") && row["deleted_at"].is_string() && !row["deleted_at"].get_ref<const std::string&>().empty();
            SqlQueryRequest tablesReq;
            tablesReq.sql = "SELECT name FROM sqlite_master WHERE type = 'table'";
            auto tablesOp = client->sqlQuery(std::move(tablesReq), {Priority::Interactive, {}});
            documents::detail::link(
                std::move(tablesOp), out,
                [client, resolvedId, alreadyTombstoned](Result<SqlQueryResult> tablesRes,
                                                        const Completion<Reply>& nextOut) {
                    if (!tablesRes) {
                        nextOut.complete(tablesRes.error());
                        return;
                    }
                    std::set<std::string> existing;
                    for (const auto& r : tablesRes.value().rows) {
                        if (!r.empty() && r[0].is_string()) existing.insert(r[0].get<std::string>());
                    }
                    const std::string uid(client->userId());
                    const std::string now = nowIso();
                    Json statements = Json::array();
                    const auto addStmt = [&](std::string sql, Json bind) {
                        statements.push_back({{"sql", std::move(sql)}, {"params", std::move(bind)}});
                    };

                    if (existing.contains("access_epochs")) {
                        addStmt("INSERT INTO access_epochs (id, kind, object_id, epoch) VALUES (?, 'project', ?, 1) "
                                "ON CONFLICT(id) DO UPDATE SET epoch = epoch + 1",
                                Json::array({"project:" + resolvedId, resolvedId}));
                    }
                    if (!alreadyTombstoned) {
                        addStmt("UPDATE projects SET deleted_at = ?, archived_at = NULL, updated_at = ? "
                                "WHERE id = ? AND user_id = ?",
                                Json::array({now, now, resolvedId, uid}));
                    }
                    if (existing.contains("nodetool_jobs")) {
                        addStmt("UPDATE nodetool_jobs SET status = 'cancelled', finished_at = ?, updated_at = ? "
                                "WHERE user_id = ? AND project_id = ? AND status NOT IN ('completed', 'failed', 'cancelled')",
                                Json::array({now, now, uid, resolvedId}));
                    }
                    const std::string threadsSub =
                        "(SELECT id FROM nodetool_threads WHERE user_id = ?1 AND project_id = ?2)";
                    if (existing.contains("nodetool_threads") && existing.contains("nodetool_messages")) {
                        addStmt("DELETE FROM nodetool_messages WHERE thread_id IN " + threadsSub,
                                Json::array({uid, resolvedId}));
                    }
                    if (existing.contains("nodetool_threads") && existing.contains("nodetool_memories")) {
                        addStmt("DELETE FROM nodetool_memories WHERE user_id = ?1 AND thread_id IN " + threadsSub,
                                Json::array({uid, resolvedId}));
                    }
                    const auto rowsOf = [](const char* table) {
                        return std::string("(SELECT id FROM ") + table + " WHERE user_id = ?1 AND project_id = ?2)";
                    };
                    const std::array<const char*, 3> refTables{
                        "nodetool_document_refs", "nodetool_document_ref_sets", "nodetool_document_admitted_files"};
                    const auto byDoc = [&](const char* table, const char* type, const std::string& sub) {
                        if (!existing.contains(table)) return;
                        addStmt(std::string("DELETE FROM ") + table + " WHERE document_type = ?3 AND document_id IN " + sub,
                                Json::array({uid, resolvedId, type}));
                    };
                    if (existing.contains("nodetool_workflows")) {
                        const std::string wfSub = rowsOf("nodetool_workflows");
                        for (const char* t : {"trigger_registrations", "nodetool_workflow_versions",
                                              "nodetool_workflow_collaborators", "nodetool_workflow_shares"}) {
                            if (existing.contains(t)) {
                                addStmt(std::string("DELETE FROM ") + t + " WHERE workflow_id IN " + wfSub,
                                        Json::array({uid, resolvedId}));
                            }
                        }
                        byDoc("nodetool_share_role_limits", "workflow", wfSub);
                        for (const char* t : refTables) byDoc(t, "workflow", wfSub);
                    }
                    struct DocCascade {
                        const char* table;
                        const char* type;
                        std::array<std::pair<const char*, const char*>, 5> children;
                    };
                    static constexpr std::array<DocCascade, 6> kDocs{{
                        {"storyboards", "storyboard", {}},
                        {"scripts", "script", {}},
                        {"timeline_sequences", "timeline", {{{"timeline_sequence_versions", "timeline_id"}}}},
                        {"image_documents", "sketch", {{{"image_document_versions", "image_document_id"}}}},
                        {"applications", "application",
                         {{{"app_instances", "application_id"}, {"application_versions", "application_id"},
                           {"application_invocations", "application_id"}, {"application_budgets", "application_id"},
                           {"application_deployments", "application_id"}}}},
                        {"js_scripts", "jsscript", {{{"js_script_versions", "js_script_id"}}}},
                    }};
                    for (const auto& doc : kDocs) {
                        if (!existing.contains(doc.table)) continue;
                        const std::string sub = rowsOf(doc.table);
                        for (const auto& [childTable, col] : doc.children) {
                            if (childTable != nullptr && existing.contains(childTable)) {
                                addStmt(std::string("DELETE FROM ") + childTable + " WHERE " + col + " IN " + sub,
                                        Json::array({uid, resolvedId}));
                            }
                        }
                        for (const char* t :
                             {"nodetool_document_collaborators", "nodetool_document_shares", "nodetool_share_role_limits"}) {
                            byDoc(t, doc.type, sub);
                        }
                        for (const char* t : refTables) byDoc(t, doc.type, sub);
                    }
                    if (existing.contains("nodetool_assets") && existing.contains("text_document_versions")) {
                        addStmt("DELETE FROM text_document_versions WHERE asset_id IN " + rowsOf("nodetool_assets"),
                                Json::array({uid, resolvedId}));
                    }
                    if (existing.contains("nodetool_predictions")) {
                        const std::string predSub = rowsOf("nodetool_predictions");
                        for (const char* t : {"nodetool_generation_attachments", "nodetool_generation_outputs",
                                              "nodetool_generation_attempts"}) {
                            if (existing.contains(t)) {
                                addStmt(std::string("DELETE FROM ") + t + " WHERE generation_id IN " + predSub,
                                        Json::array({uid, resolvedId}));
                            }
                        }
                    }
                    const bool willDisposeFolder = client->supports(wire::capability::kProjectsCreate);
                    static constexpr std::array<const char*, 27> kProjectTables{
                        "storyboards", "scripts", "timeline_sequences", "image_documents", "applications", "js_scripts",
                        "games", "nodetool_assets", "nodetool_workflows", "nodetool_threads", "nodetool_jobs",
                        "nodetool_workspaces", "nodetool_predictions", "project_blobs", "project_workspace_hashes",
                        "transfer_placements", "transferred_conversations", "revision_set_files",
                        "revision_set_workspace_files", "revision_set_entries", "revision_sets", "cloud_receives",
                        "cloud_sends", "cloud_link_files", "cloud_link_workspace_files", "cloud_link_documents",
                        "cloud_links"};
                    for (const char* t : kProjectTables) {
                        // T13P2-7: leave `nodetool_workspaces` readable for `projects.disposeFolder`
                        // after the DB tombstone+cascade commits; `projects.disposeFolder` removes it.
                        if (willDisposeFolder && std::string_view(t) == "nodetool_workspaces") continue;
                        if (existing.contains(t)) {
                            addStmt(std::string("DELETE FROM ") + t + " WHERE user_id = ? AND project_id = ?",
                                    Json::array({uid, resolvedId}));
                        }
                    }

                    Json batchParams = {
                        {"statements", std::move(statements)},
                        {"events",
                         Json::array({{{"kind", "project"},
                                       {"id", resolvedId},
                                       {"projectId", resolvedId},
                                       {"change", "deleted"}}})},
                    };
                    // T13P2-7: commit the DB tombstone + cascade FIRST so a failed DB write never
                    // leaves a live project whose folder was already disposed on disk.
                    CallOptions bOpts;
                    bOpts.priority = Priority::Interactive;
                    bOpts.requireCapabilities = {std::string(wire::capability::kSql)};
                    auto batchOp = client->call("sql.batch", std::move(batchParams), {}, std::move(bOpts));
                    documents::detail::link(
                        std::move(batchOp), nextOut,
                        [client, resolvedId, willDisposeFolder](Result<Reply> r, const Completion<Reply>& out) {
                            if (!r) {
                                out.complete(r.error());
                                return;
                            }
                            if (!willDisposeFolder) {
                                const Json body = {{"ok", true}, {"folder", {{"action", "none"}, {"path", nullptr}}}};
                                out.complete(Reply{body, detail::bytesOf(body.dump())});
                                return;
                            }
                            CallOptions disposeOpts;
                            disposeOpts.priority = Priority::Interactive;
                            disposeOpts.requireCapabilities = {std::string(wire::capability::kProjectsCreate)};
                            auto disposeOp = client->call("projects.disposeFolder", Json{{"id", resolvedId}}, {},
                                                          std::move(disposeOpts));
                            documents::detail::link(
                                std::move(disposeOp), out, [](Result<Reply> disposed, const Completion<Reply>& last) {
                                    if (!disposed) {
                                        last.complete(disposed.error());
                                        return;
                                    }
                                    Json folder = {{"action", "none"}, {"path", nullptr}};
                                    if (disposed.value().result.is_object() &&
                                        disposed.value().result.contains("folder") &&
                                        disposed.value().result["folder"].is_object()) {
                                        folder = disposed.value().result["folder"];
                                    }
                                    const Json body = {{"ok", true}, {"folder", std::move(folder)}};
                                    last.complete(Reply{body, detail::bytesOf(body.dump())});
                                });
                        });
                });
        });
    return op;
}

Op<Reply> projectCreateGeneric(const std::shared_ptr<Client>& client, const Json& params) {
    const std::string name = jsonString(params, "name");
    if (name.empty()) return detail::failedOp<Reply>(Error{Errc::Invalid, "projects.create needs a name", "name"});
    const std::string id = jsonString(params, "id", transport::randomHex32());
    const std::string kind = jsonString(params, "kind", "project");
    const std::string now = nowIso();
    Json values = {{"id", id},
                   {"user_id", std::string(client->userId())},
                   {"name", name},
                   {"kind", kind},
                   {"created_at", now},
                   {"updated_at", now}};
    if (params.contains("workspace_id") && params["workspace_id"].is_string()) values["workspace_id"] = params["workspace_id"];
    if (params.contains("thread_id") && params["thread_id"].is_string()) values["thread_id"] = params["thread_id"];
    RowsWriteRequest req;
    req.mutationId = transport::randomHex32();
    req.ops = Json::array({{{"put", "project"}, {"values", std::move(values)}}});
    req.events = Json::array({{{"kind", "project"}, {"id", id}, {"projectId", id}, {"change", "created"}}});
    CallOptions opts;
    opts.priority = Priority::Interactive;
    opts.requireCapabilities = {std::string(wire::capability::kStoreGeneric)};
    return detail::mapReply<Reply>(
        detail::mapReply<Reply>(
            client->call("rows.write", {{"mutationId", req.mutationId}},
                         detail::bytesOf(Json{{"mutationId", req.mutationId},
                                              {"ops", req.ops},
                                              {"events", req.events}}
                                             .dump()),
                         std::move(opts)),
            [](Reply r) -> Result<Reply> {
                const Json body = Json::parse(detail::textOf(r.payload), nullptr, false);
                if (body.is_object() && body.contains("results") && body["results"].is_array() && !body["results"].empty()) {
                    return Reply{r.result, detail::bytesOf(body["results"][0].dump())};
                }
                return r;
            }),
        [](Reply r) -> Result<Reply> { return r; });
}

Op<Reply> projectUpdateGeneric(const std::shared_ptr<Client>& client, const Json& params) {
    const std::string id = jsonString(params, "id");
    const Json patch = params.contains("patch") && params["patch"].is_object() ? params["patch"] : params;
    if (id.empty()) return detail::failedOp<Reply>(Error{Errc::Invalid, "projects.update needs an id", "id"});
    Completion<Reply> done;
    auto op = done.operation();
    const RawClientAdapter adapter = makeRawAdapter(*client);
    documents::detail::link(
        getRowGeneric(adapter, "project", id,
                      Json::array({"id", "name", "archived_at", "deleted_at", "thread_id", "workspace_id", "updated_at"}),
                      {Priority::Interactive, {}}),
        done, [client, id, patch](Result<Reply> got, const Completion<Reply>& out) {
            if (!got) {
                out.complete(got.error());
                return;
            }
            const Json row = Json::parse(detail::textOf(got.value().payload), nullptr, false);
            if (row.is_discarded() || row.is_null() || !row.is_object() ||
                (row.contains("deleted_at") && row["deleted_at"].is_string() &&
                 !row["deleted_at"].get_ref<const std::string&>().empty())) {
                out.complete(Error{Errc::NotFound, "Project not found", "id"});
                return;
            }
            const std::string resolvedId = jsonString(row, "id", id);
            const std::string baseAt = jsonString(row, "updated_at");
            const std::string nextAt = nextIsoAfter(baseAt);
            Json set = {{"updated_at", nextAt}};
            for (const char* col : {"name", "archived_at", "deleted_at", "thread_id", "workspace_id"}) {
                if (patch.contains(col)) set[col] = patch[col];
            }
            RowsWriteRequest req;
            req.mutationId = transport::randomHex32();
            req.ops = Json::array({{{"patch", "project"},
                                    {"id", resolvedId},
                                    {"expect", {{"updated_at", baseAt}}},
                                    {"set", std::move(set)}}});
            req.events = Json::array(
                {{{"kind", "project"}, {"id", resolvedId}, {"projectId", resolvedId}, {"change", "updated"}}});
            CallOptions opts;
            opts.priority = Priority::Interactive;
            opts.requireCapabilities = {std::string(wire::capability::kStoreGeneric)};
            documents::detail::link(rowsWrite(*client, std::move(req), std::move(opts)), out,
                                    [](Result<RowsWriteReply> written, const Completion<Reply>& last) {
                                        if (!written) {
                                            last.complete(written.error());
                                            return;
                                        }
                                        if (written.value().results.is_array() && !written.value().results.empty()) {
                                            last.complete(Reply{Json::object(), detail::bytesOf(written.value().results[0].dump())});
                                            return;
                                        }
                                        last.complete(Error{Errc::Corrupt, "project update returned no row", {}});
                                    });
        });
    return op;
}

Op<Reply> assetCreateFolderGeneric(const std::shared_ptr<Client>& client, const Json& params) {
    const std::string name = jsonString(params, "name");
    const bool hasParentId = (params.contains("parentId") && params["parentId"].is_string()) ||
                             (params.contains("parent_id") && params["parent_id"].is_string());
    const std::string parentId = jsonString(params, "parentId", jsonString(params, "parent_id"));
    std::string projectId = jsonString(params, "projectId", jsonString(params, "project_id", "default"));
    if (projectId.empty()) projectId = "default";
    if (name.empty() || !hasParentId) {
        return detail::failedOp<Reply>(Error{Errc::Invalid, "assets.createFolder needs name and parentId", "name"});
    }
    const auto createRow = [client, name, parentId, projectId](const Completion<Reply>& out) {
        const std::string id = transport::randomHex32();
        const std::string now = nowIso();
        Json values = {{"id", id},
                       {"user_id", std::string(client->userId())},
                       {"project_id", projectId},
                       {"parent_id", parentId},
                       {"name", name},
                       {"content_type", "folder"},
                       {"favorite", false},
                       {"created_at", now},
                       {"updated_at", now}};
        RowsWriteRequest req;
        req.mutationId = transport::randomHex32();
        req.ops = Json::array({{{"put", "asset"}, {"values", std::move(values)}}});
        req.events = Json::array({{{"kind", "asset"},
                                   {"id", id},
                                   {"projectId", answeredProject(client->userId(), projectId)},
                                   {"change", "created"}}});
        CallOptions opts;
        opts.priority = Priority::Interactive;
        opts.requireCapabilities = {std::string(wire::capability::kStoreGeneric)};
        documents::detail::link(
            client->call("rows.write", {{"mutationId", req.mutationId}},
                         detail::bytesOf(Json{{"mutationId", req.mutationId}, {"ops", req.ops}, {"events", req.events}}.dump()),
                         std::move(opts)),
            out, [](Result<Reply> r, const Completion<Reply>& last) {
                if (!r) {
                    last.complete(r.error());
                    return;
                }
                const Json body = Json::parse(detail::textOf(r.value().payload), nullptr, false);
                if (body.is_object() && body.contains("results") && body["results"].is_array() && !body["results"].empty()) {
                    last.complete(Reply{r.value().result, detail::bytesOf(body["results"][0].dump())});
                    return;
                }
                last.complete(std::move(r).value());
            });
    };
    Completion<Reply> done;
    auto op = done.operation();
    if (projectId != "default" && client->supports("assets.manage.v1")) {
        resolveProjectFolderAsync(
            client, projectId,
            [client, params, done, createRow](Result<std::pair<std::string, std::optional<fs::path>>> projRes) {
                if (projRes && projRes.value().second.has_value()) {
                    // Folder-backed projects manage real directories via assets.manage.v1 (`dir:...`).
                    documents::detail::link(
                        client->call("assets.createFolder", params, {}, {Priority::Interactive, {}}), done,
                        [](Result<Reply> r, const Completion<Reply>& last) { last.complete(std::move(r)); });
                    return;
                }
                createRow(done);
            });
        return op;
    }
    createRow(done);
    return op;
}

Op<Reply> assetUpdateMetadataGeneric(const std::shared_ptr<Client>& client, const Json& params) {
    const std::string id = jsonString(params, "id");
    if (id.empty()) return detail::failedOp<Reply>(Error{Errc::Invalid, "assets.updateMetadata needs an id", "id"});
    // W3P2-10: `dir:...` directory IDs are virtual project directories managed by `assets.manage.v1`.
    if (id.starts_with("dir:")) {
        if (client->supports("assets.manage.v1")) {
            return client->call("assets.updateMetadata", params, {}, {Priority::Interactive, {}});
        }
        return detail::failedOp<Reply>(
            Error{Errc::Unsupported, "directory asset updates require assets.manage.v1", "id"});
    }
    Completion<Reply> done;
    auto op = done.operation();
    const RawClientAdapter adapter = makeRawAdapter(*client);
    documents::detail::link(
        getRowGeneric(adapter, "asset", id,
                      Json::array({"id", "project_id", "parent_id", "name", "content_type", "favorite", "metadata",
                                   "workspace_path", "updated_at"}),
                      {Priority::Interactive, {}}),
        done, [client, id, params](Result<Reply> got, const Completion<Reply>& out) {
            if (!got) {
                out.complete(got.error());
                return;
            }
            const Json row = Json::parse(detail::textOf(got.value().payload), nullptr, false);
            if (row.is_discarded() || row.is_null() || !row.is_object()) {
                out.complete(Error{Errc::NotFound, "Asset not found", "id"});
                return;
            }
            const std::string resolvedId = jsonString(row, "id", id);
            const std::string wsPath = jsonString(row, "workspace_path");
            const bool hasName = params.contains("name") && params["name"].is_string();
            const bool hasParent = (params.contains("parentId") && params["parentId"].is_string()) ||
                                   (params.contains("parent_id") && params["parent_id"].is_string());
            const std::string targetParent = jsonString(params, "parentId", jsonString(params, "parent_id"));
            // W3P2-10: Keep folder-backed asset rename/move and `dir:...` parent moves on the
            // asset lifecycle handler (with resolved ID) so files move on disk atomically with DB rows.
            if ((!wsPath.empty() && (hasName || hasParent)) || targetParent.starts_with("dir:")) {
                if (!client->supports("assets.manage.v1")) {
                    out.complete(Error{Errc::Unsupported,
                                       "folder-backed asset rename or move requires assets.manage.v1",
                                       "workspace_path"});
                    return;
                }
                Json forwarded = params;
                forwarded["id"] = resolvedId;
                if (forwarded.contains("parent_id") && !forwarded.contains("parentId")) {
                    forwarded["parentId"] = forwarded["parent_id"];
                }
                documents::detail::link(
                    client->call("assets.updateMetadata", std::move(forwarded), {}, {Priority::Interactive, {}}), out,
                    [](Result<Reply> r, const Completion<Reply>& last) { last.complete(std::move(r)); });
                return;
            }
            const std::string projectId = answeredProject(client->userId(), jsonString(row, "project_id"));
            const std::string baseAt = jsonString(row, "updated_at");
            // Check CAS on expectedMetadata when metadata update requested.
            if (params.contains("metadata")) {
                if (!params["metadata"].is_object()) {
                    out.complete(Error{Errc::Invalid, "metadata must be a JSON object", "metadata"});
                    return;
                }
                if (params.contains("expectedMetadata")) {
                    const Json storedMeta = parseRowJsonField(row, "metadata", nullptr);
                    if (storedMeta != params["expectedMetadata"]) {
                        out.complete(Error{Errc::Conflict, "asset metadata changed concurrently", "metadata"});
                        return;
                    }
                }
            }
            Json set = {{"updated_at", nextIsoAfter(baseAt)}};
            if (params.contains("name") && params["name"].is_string()) set["name"] = params["name"];
            if (params.contains("parentId") && params["parentId"].is_string()) set["parent_id"] = params["parentId"];
            else if (params.contains("parent_id") && params["parent_id"].is_string()) set["parent_id"] = params["parent_id"];
            if (params.contains("favorite") && params["favorite"].is_boolean()) set["favorite"] = params["favorite"];
            if (params.contains("metadata") && params["metadata"].is_object()) set["metadata"] = params["metadata"];
            if (set.size() <= 1) {
                out.complete(Error{Errc::Invalid, "assets.updateMetadata needs a name, parentId, favorite or metadata", "params"});
                return;
            }
            RowsWriteRequest req;
            req.mutationId = transport::randomHex32();
            req.ops = Json::array({{{"patch", "asset"},
                                    {"id", resolvedId},
                                    {"expect", {{"updated_at", baseAt}}},
                                    {"set", std::move(set)}}});
            req.events = Json::array({{{"kind", "asset"}, {"id", resolvedId}, {"projectId", projectId}, {"change", "updated"}}});
            CallOptions opts;
            opts.priority = Priority::Interactive;
            opts.requireCapabilities = {std::string(wire::capability::kStoreGeneric)};
            documents::detail::link(rowsWrite(*client, std::move(req), std::move(opts)), out,
                                    [](Result<RowsWriteReply> written, const Completion<Reply>& last) {
                                        if (!written) {
                                            last.complete(written.error());
                                            return;
                                        }
                                        if (written.value().results.is_array() && !written.value().results.empty()) {
                                            last.complete(Reply{Json::object(), detail::bytesOf(written.value().results[0].dump())});
                                            return;
                                        }
                                        last.complete(Error{Errc::Corrupt, "asset update returned no row", {}});
                                    });
        });
    return op;
}

Op<Reply> documentRenameGeneric(const std::shared_ptr<Client>& client, const Json& params) {
    const auto kind = documentKindFromName(jsonString(params, "kind"));
    const std::string id = jsonString(params, "id");
    const std::string name = jsonString(params, "name");
    if (!kind.has_value() || id.empty() || name.empty()) {
        return detail::failedOp<Reply>(Error{Errc::Invalid, "documents.rename needs kind, id and name", "name"});
    }
    const std::string wireKind(documentKindName(*kind));
    Completion<Reply> done;
    auto op = done.operation();
    CallOptions getOpts;
    getOpts.priority = Priority::Interactive;
    getOpts.requireCapabilities = {std::string(wire::capability::kStoreGeneric)};
    const RawClientAdapter adapter = makeRawAdapter(*client);
    documents::detail::link(
        getRowGeneric(adapter, wireKind, id, Json::array({"id", "project_id", "updated_at"}), std::move(getOpts)),
        done, [client, wireKind, id, name](Result<Reply> got, const Completion<Reply>& out) {
            if (!got) {
                out.complete(got.error());
                return;
            }
            const Json row = Json::parse(detail::textOf(got.value().payload), nullptr, false);
            if (row.is_discarded() || row.is_null() || !row.is_object()) {
                out.complete(Error{Errc::NotFound, wireKind + " not found", "id"});
                return;
            }
            const std::string resolvedId = jsonString(row, "id", id);
            const std::string projectId = answeredProject(client->userId(), jsonString(row, "project_id"));
            const std::string baseAt = jsonString(row, "updated_at");
            const std::string nextAt = nextIsoAfter(baseAt);
            RowsWriteRequest req;
            req.mutationId = transport::randomHex32();
            req.ops = Json::array({{{"patch", wireKind},
                                    {"id", resolvedId},
                                    {"expect", {{"updated_at", baseAt}}},
                                    {"set", {{"name", name}, {"updated_at", nextAt}}}}});
            req.events = Json::array({{{"kind", wireKind},
                                       {"id", resolvedId},
                                       {"projectId", projectId},
                                       {"change", "updated"},
                                       {"revision", {{"updatedAt", nextAt}}}}});
            CallOptions wOpts;
            wOpts.priority = Priority::Interactive;
            wOpts.requireCapabilities = {std::string(wire::capability::kStoreGeneric)};
            documents::detail::link(
                rowsWrite(*client, std::move(req), std::move(wOpts)), out,
                [resolvedId, name, projectId, nextAt](Result<RowsWriteReply> written, const Completion<Reply>& last) {
                    if (!written) {
                        last.complete(written.error());
                        return;
                    }
                    Json res = {{"id", resolvedId},
                                {"name", name},
                                {"projectId", projectId},
                                {"revision", {{"updatedAt", nextAt}}}};
                    last.complete(Reply{res, detail::bytesOf(res.dump())});
                });
        });
    return op;
}

Op<Reply> assignDocumentGeneric(const std::shared_ptr<Client>& client, const Json& params) {
    const std::string projectId = jsonString(params, "projectId");
    const std::string type = jsonString(params, "type");
    const std::string ref = jsonString(params, "ref");
    if (projectId.empty() || type.empty() || ref.empty()) {
        return detail::failedOp<Reply>(
            Error{Errc::Invalid, "projects.assignDocument needs projectId, type and ref", "params"});
    }
    if (type != "entity") {
        return detail::failedOp<Reply>(Error{Errc::Unsupported, "projects.assignDocument moves entities only", "type"});
    }
    Completion<Reply> done;
    auto op = done.operation();
    CallOptions getOpts;
    getOpts.priority = Priority::Interactive;
    getOpts.requireCapabilities = {std::string(wire::capability::kStoreGeneric)};
    const RawClientAdapter adapter = makeRawAdapter(*client);
    documents::detail::link(
        getRowGeneric(adapter, "asset", ref,
                      Json::array({"id", "project_id", "metadata", "workspace_path", "updated_at"}), std::move(getOpts)),
        done, [client, projectId, ref](Result<Reply> got, const Completion<Reply>& out) {
            if (!got) {
                out.complete(got.error());
                return;
            }
            const Json row = Json::parse(detail::textOf(got.value().payload), nullptr, false);
            if (row.is_discarded() || row.is_null() || !row.is_object()) {
                out.complete(Error{Errc::NotFound, "Entity not found", "ref"});
                return;
            }
            const Json meta = parseRowJsonField(row, "metadata", nullptr);
            if (!meta.is_object() || !meta.contains("nodetool_entity") || !meta["nodetool_entity"].is_object()) {
                out.complete(Error{Errc::NotFound, "Entity not found", "ref"});
                return;
            }
            const std::string currentProject = jsonString(row, "project_id");
            const std::string wsPath = jsonString(row, "workspace_path");
            if (!wsPath.empty() && currentProject != projectId) {
                out.complete(Error{Errc::Unsupported,
                                   "the entity is a file in its project folder, and its move is not ported yet",
                                   "workspace_path"});
                return;
            }
            const std::string resolvedId = jsonString(row, "id", ref);
            const std::string baseAt = jsonString(row, "updated_at");
            const auto doPatch = [client, projectId, resolvedId, baseAt, out]() {
                const std::string nextAt = nextIsoAfter(baseAt);
                RowsWriteRequest req;
                req.mutationId = transport::randomHex32();
                req.ops = Json::array({{{"patch", "asset"},
                                        {"id", resolvedId},
                                        {"expect", {{"updated_at", baseAt}}},
                                        {"set", {{"project_id", projectId}, {"updated_at", nextAt}}}}});
                req.events = Json::array({{{"kind", "asset"},
                                           {"id", resolvedId},
                                           {"projectId", answeredProject(client->userId(), projectId)},
                                           {"change", "updated"},
                                           {"revision", {{"updatedAt", nextAt}}}}});
                CallOptions wOpts;
                wOpts.priority = Priority::Interactive;
                wOpts.requireCapabilities = {std::string(wire::capability::kStoreGeneric)};
                documents::detail::link(rowsWrite(*client, std::move(req), std::move(wOpts)), out,
                                        [](Result<RowsWriteReply> written, const Completion<Reply>& last) {
                                            if (!written) last.complete(written.error());
                                            else last.complete(Reply{Json::object(), detail::bytesOf("{}")});
                                        });
            };
            if (projectId == "default") {
                doPatch();
                return;
            }
            documents::detail::link(
                client->call("rows.get",
                             {{"kind", "project"}, {"id", projectId}, {"columns", Json::array({"id", "deleted_at"})}},
                             {}, {Priority::Interactive, {}}),
                out, [doPatch](Result<Reply> projGot, const Completion<Reply>& nextOut) {
                    if (!projGot) {
                        nextOut.complete(projGot.error());
                        return;
                    }
                    const Json proj = Json::parse(detail::textOf(projGot.value().payload), nullptr, false);
                    if (proj.is_discarded() || proj.is_null() || !proj.is_object() ||
                        (proj.contains("deleted_at") && proj["deleted_at"].is_string() &&
                         !proj["deleted_at"].get_ref<const std::string&>().empty())) {
                        nextOut.complete(Error{Errc::NotFound, "Project not found", "projectId"});
                        return;
                    }
                    doPatch();
                });
        });
    return op;
}

Op<Reply> assetDeleteGeneric(const std::shared_ptr<Client>& client, const Json& params) {
    const std::string id = jsonString(params, "id");
    if (id.empty()) return detail::failedOp<Reply>(Error{Errc::Invalid, "assets.delete needs an id", "id"});
    // W3P2-10: `dir:...` directory IDs are virtual project directories managed by `assets.manage.v1`.
    if (id.starts_with("dir:")) {
        if (client->supports("assets.manage.v1")) {
            return client->call("assets.delete", params, {}, {Priority::Interactive, {}});
        }
        return detail::failedOp<Reply>(
            Error{Errc::Unsupported, "directory asset deletion requires assets.manage.v1", "id"});
    }
    Completion<Reply> done;
    auto op = done.operation();
    const RawClientAdapter adapter = makeRawAdapter(*client);
    auto rowOp = getRowGeneric(adapter, "asset", id,
                               Json::array({"id", "project_id", "content_type", "workspace_path", "updated_at"}),
                               {Priority::Interactive, {}});
    documents::detail::link(
        std::move(rowOp), done, [client, id](Result<Reply> got, const Completion<Reply>& out) {
            if (!got) {
                out.complete(got.error());
                return;
            }
            const Json row = Json::parse(detail::textOf(got.value().payload), nullptr, false);
            if (row.is_discarded() || row.is_null() || !row.is_object()) {
                out.complete(Error{Errc::NotFound, "Asset not found", "id"});
                return;
            }
            const std::string resolvedId = jsonString(row, "id", id);
            const std::string projectId = answeredProject(client->userId(), jsonString(row, "project_id"));
            const std::string contentType = jsonString(row, "content_type");
            const std::string wsPath = jsonString(row, "workspace_path");
            // W3P2-10 & W3P3-8: Keep folder-backed asset and folder deletion on the asset lifecycle
            // handler (with resolved ID) so directories, recursive subtrees, CAS blobs, and system-asset
            // protections match `asset_manage.cpp:1104`. If `assets.manage.v1` is absent, refuse
            // immediately instead of querying direct children or issuing partial generic deletes.
            if (!wsPath.empty() || contentType == "folder") {
                if (!client->supports("assets.manage.v1")) {
                    out.complete(Error{Errc::Unsupported,
                                       "folder and folder-backed asset deletion requires assets.manage.v1",
                                       "id"});
                    return;
                }
                documents::detail::link(
                    client->call("assets.delete", {{"id", resolvedId}}, {}, {Priority::Interactive, {}}), out,
                    [](Result<Reply> r, const Completion<Reply>& last) { last.complete(std::move(r)); });
                return;
            }
            RowsWriteRequest req;
            req.mutationId = transport::randomHex32();
            req.ops = Json::array({{{"delete", "asset"}, {"id", resolvedId}, {"expect", {{"id", resolvedId}}}}});
            req.events = Json::array(
                {{{"kind", "asset"}, {"id", resolvedId}, {"projectId", projectId}, {"change", "deleted"}}});
            CallOptions opts;
            opts.priority = Priority::Interactive;
            opts.requireCapabilities = {std::string(wire::capability::kStoreGeneric)};
            documents::detail::link(rowsWrite(*client, std::move(req), std::move(opts)), out,
                                    [](Result<RowsWriteReply> written, const Completion<Reply>& last) {
                                        if (!written) last.complete(written.error());
                                        else last.complete(Reply{Json{{"deleted", true}}, detail::bytesOf(R"({"deleted":true})")});
                                    });
        });
    return op;
}

} // namespace

Op<Reply> getRowGeneric(const RawClientAdapter& adapter, std::string kind, std::string id, Json columns,
                        CallOptions options) {
    if (!isHex12Lower(id)) {
        return adapter.call("rows.get", {{"kind", std::move(kind)}, {"id", std::move(id)}, {"columns", std::move(columns)}},
                            {}, std::move(options));
    }
    // W3P2-6 & W3P3-5: Mirror `store_common.cpp:294` (`findOwned`): check exact `id = input` first so
    // exact 12-char legacy IDs resolve directly, then scan the full lexicographical prefix range
    // `(id, prefixNext(id))` (covering any suffix byte, e.g. `z-legacy`) with ambiguity refusal.
    // Construct the exact `rows.get` call in its own statement before moving captures into the callback
    // so right-to-left argument evaluation (e.g. MSVC) cannot see moved-from `kind`/`id`/`columns`/`options`.
    Completion<Reply> done;
    auto op = done.operation();
    auto exactOp = adapter.call("rows.get", {{"kind", kind}, {"id", id}, {"columns", columns}}, {}, options);
    documents::detail::link(
        std::move(exactOp), done,
        [adapter, kind = std::move(kind), id = std::move(id), columns = std::move(columns),
         options = std::move(options)](Result<Reply> exact, const Completion<Reply>& out) mutable {
            if (!exact) {
                out.complete(exact.error());
                return;
            }
            const Json parsedExact = Json::parse(detail::textOf(exact.value().payload), nullptr, false);
            if (parsedExact.is_discarded()) {
                out.complete(Error{Errc::Corrupt, "rows.get reply is not valid JSON", {}});
                return;
            }
            if (!parsedExact.is_null()) {
                out.complete(std::move(exact).value());
                return;
            }
            // Every character in `id` is lowercase hex ('0'..'9' or 'a'..'f', <= 0x66), so
            // incrementing the last byte produces the exact next printable ASCII prefix bound
            // under SQLite BINARY collation. Since exact `id` was absent above, `s > id AND s < upper`
            // matches every string whose 12-byte prefix equals `id`, regardless of suffix characters.
            std::string upper = id;
            upper.back() = static_cast<char>(upper.back() + 1);
            auto listOp = adapter.call("rows.list",
                                       {{"kind", std::move(kind)},
                                        {"where", Json::array({{{"column", "id"}, {"op", ">"}, {"value", id}},
                                                               {{"column", "id"}, {"op", "<"}, {"value", upper}}})},
                                        {"limit", 2},
                                        {"columns", std::move(columns)}},
                                       {}, std::move(options));
            documents::detail::link(
                std::move(listOp), out, [id = std::move(id)](Result<Reply> listed, const Completion<Reply>& last) {
                    if (!listed) {
                        last.complete(listed.error());
                        return;
                    }
                    const Json parsed = Json::parse(detail::textOf(listed.value().payload), nullptr, false);
                    if (parsed.is_discarded()) {
                        last.complete(Error{Errc::Corrupt, "rows.list prefix lookup reply is not valid JSON", {}});
                        return;
                    }
                    const Json rows = extractRowsArray(parsed);
                    if (rows.empty()) {
                        last.complete(Reply{Json::object(), detail::bytesOf("null")});
                        return;
                    }
                    if (rows.size() > 1) {
                        last.complete(Error{Errc::Invalid, "ambiguous short id prefix: " + id, "id"});
                        return;
                    }
                    last.complete(Reply{Json::object(), detail::bytesOf(rows[0].dump())});
                });
        });
    return op;
}

bool supportsGenericMethod(const Client& client, std::string_view method) noexcept {
    const bool hasGeneric = client.supports(wire::capability::kStoreGeneric);
    if (!hasGeneric) return false;
    const bool hasRefs = client.supports(wire::capability::kRowsReplaceRefs);
    if (method == "documents.create" || method == "documents.rename" || method == "workflows.create" ||
        method == "documents.restoreVersion") {
        return hasRefs;
    }
    if (method == "projects.remove") {
        return client.supports(wire::capability::kSql);
    }
    return method == "documents.remove" || method == "documents.versions" || method == "documents.version" ||
           method == "documents.createVersion" || method == "documents.renameVersion" ||
           method == "documents.deleteVersion" || method == "projects.create" || method == "projects.update" ||
           method == "projects.assignDocument" || method == "workflows.remove" || method == "assets.updateMetadata" ||
           method == "assets.createFolder" || method == "assets.delete" || method == "settings.list" ||
           method == "settings.get" || method == "settings.update" || method == "settings.delete" ||
           method == "settings.toolRules" || method == "settings.setToolRule";
}

Result<Ordered> shapeLoadedDocumentRow(DocumentKind kind, std::string_view userId, const Json& row) {
    if (!row.is_object()) {
        return Error{Errc::Corrupt, "document row is not a JSON object", {}};
    }
    const std::string rowUser = jsonString(row, "user_id", std::string(userId));
    const auto setIfNonEmpty = [&](Ordered& out, const char* targetKey, const char* col) {
        const std::string v = jsonString(row, col);
        if (!v.empty()) out[targetKey] = v;
    };
    switch (kind) {
    case DocumentKind::Script: {
        Ordered doc = parseRowJsonField(row, "document", Ordered::object());
        if (!doc.is_object()) return Error{Errc::Corrupt, "script document is not a JSON object", "document"};
        if (!doc.contains("cast") || doc["cast"].is_null()) doc["cast"] = Ordered::array();
        if (!doc.contains("sections") || doc["sections"].is_null()) doc["sections"] = Ordered::array();
        Ordered out = {{"id", jsonString(row, "id")},
                    {"projectId", answeredProject(rowUser, jsonString(row, "project_id"))},
                    {"name", jsonString(row, "name")},
                    {"document", std::move(doc)},
                    {"createdAt", jsonString(row, "created_at")},
                    {"updatedAt", jsonString(row, "updated_at")}};
        setIfNonEmpty(out, "timelineId", "timeline_id");
        setIfNonEmpty(out, "storyboardId", "storyboard_id");
        return out;
    }
    case DocumentKind::Storyboard: {
        Ordered doc = parseRowJsonField(row, "document", Ordered::object());
        if (!doc.is_object()) return Error{Errc::Corrupt, "storyboard document is not a JSON object", "document"};
        if (!doc.contains("entityIds") || doc["entityIds"].is_null()) doc["entityIds"] = Ordered::array();
        if (!doc.contains("look_preset_ids") || doc["look_preset_ids"].is_null()) doc["look_preset_ids"] = Ordered::array();
        if (!doc.contains("setupStage") || doc["setupStage"].is_null()) doc["setupStage"] = "done";
        if (!doc.contains("genre") || doc["genre"].is_null()) doc["genre"] = "";
        if (doc.contains("screenplay") && doc["screenplay"].is_object()) {
            if (doc.contains("shots")) doc["screenplay"]["shots"] = doc["shots"];
            else doc["screenplay"].erase("shots");
        }
        Ordered out = {{"id", jsonString(row, "id")},
                    {"projectId", answeredProject(rowUser, jsonString(row, "project_id"))},
                    {"name", jsonString(row, "name")},
                    {"document", std::move(doc)},
                    {"createdAt", jsonString(row, "created_at")},
                    {"updatedAt", jsonString(row, "updated_at")}};
        setIfNonEmpty(out, "timelineId", "timeline_id");
        return out;
    }
    case DocumentKind::ImageDocument: {
        Ordered doc = parseRowJsonField(row, "document", Ordered::object());
        if (!doc.is_object()) return Error{Errc::Corrupt, "sketch document is not a JSON object", "document"};
        Ordered out = {{"id", jsonString(row, "id")},
                    {"projectId", answeredProject(rowUser, jsonString(row, "project_id"))},
                    {"name", jsonString(row, "name")},
                    {"width", row.value("width", Json(1024))},
                    {"height", row.value("height", Json(1024))},
                    {"backgroundColor", row.value("background_color", Json("#ffffff"))},
                    {"document", std::move(doc)},
                    {"createdAt", jsonString(row, "created_at")},
                    {"updatedAt", jsonString(row, "updated_at")}};
        setIfNonEmpty(out, "workflowId", "workflow_id");
        setIfNonEmpty(out, "thumbnailAssetId", "thumbnail_asset_id");
        return out;
    }
    case DocumentKind::Timeline: {
        Ordered doc = parseRowJsonField(row, "document", Ordered::object());
        if (!doc.is_object()) return Error{Errc::Corrupt, "timeline document is not a JSON object", "document"};
        for (const char* k : {"tracks", "clips", "markers"}) {
            if (!doc.contains(k) || !doc[k].is_array()) {
                return Error{Errc::Corrupt, "timeline document must contain tracks, clips, and markers arrays", "document"};
            }
        }
        Ordered out = {{"id", jsonString(row, "id")},
                    {"projectId", answeredProject(rowUser, jsonString(row, "project_id"))},
                    {"name", jsonString(row, "name")},
                    {"fps", row.value("fps", Json(30))},
                    {"width", row.value("width", Json(1920))},
                    {"height", row.value("height", Json(1080))},
                    {"durationMs", row.value("duration_ms", Json(0))},
                    {"createdAt", jsonString(row, "created_at")},
                    {"updatedAt", jsonString(row, "updated_at")},
                    {"schemaVersion", row.value("schema_version", Json(1))}};
        setIfNonEmpty(out, "workflowId", "workflow_id");
        // Preserve the stored document order while keeping row metadata authoritative.
        static constexpr std::array<std::string_view, 17> fields{
            "dropFrame", "tracks", "trackFolders", "clips", "markers", "storyboardMaterializations", "transcript",
            "scriptEnabled", "tempo", "master", "music", "camera2d", "setup", "templateId", "source", "mediaTracks",
            "workingColorSpaceVersion"};
        for (const auto& [key, value] : doc.items()) {
            if (std::ranges::find(fields, key) != fields.end()) out[key] = value;
        }
        if (!out.contains("transcript") || out["transcript"].is_null()) out["transcript"] = Ordered::array();
        return out;
    }
    case DocumentKind::JsScript: {
        Ordered doc = parseRowJsonField(row, "document", Ordered::object());
        if (!doc.is_object()) return Error{Errc::Corrupt, "jsscript document is not a JSON object", "document"};
        return Ordered{{"id", jsonString(row, "id")},
                    {"projectId", jsonString(row, "project_id")},
                    {"name", jsonString(row, "name")},
                    {"document", std::move(doc)},
                    {"createdAt", jsonString(row, "created_at")},
                    {"updatedAt", jsonString(row, "updated_at")}};
    }
    case DocumentKind::Application: {
        Ordered doc = parseRowJsonField(row, "document", Ordered::object());
        if (!doc.is_object()) return Error{Errc::Corrupt, "application document is not a JSON object", "document"};
        return Ordered{{"id", jsonString(row, "id")},
                    {"projectId", jsonString(row, "project_id")},
                    {"name", jsonString(row, "name")},
                    {"description", jsonString(row, "description")},
                    {"document", std::move(doc)},
                    {"createdAt", jsonString(row, "created_at")},
                    {"updatedAt", jsonString(row, "updated_at")}};
    }
    case DocumentKind::Workflow: {
        Ordered out = row;
        out["project_id"] = answeredProject(rowUser, jsonString(row, "project_id"));
        if (!out.contains("description") || out["description"].is_null()) out["description"] = "";
        out["tags"] = parseRowJsonField(row, "tags", Ordered::array());
        out["graph"] = parseRowJsonField(row, "graph", Ordered{{"nodes", Ordered::array()}, {"edges", Ordered::array()}});
        if (out.contains("settings") && out["settings"].is_string()) out["settings"] = parseRowJsonField(row, "settings", nullptr);
        if (out.contains("app_doc") && out["app_doc"].is_string()) out["app_doc"] = parseRowJsonField(row, "app_doc", nullptr);
        if (!out.contains("run_mode") || out["run_mode"].is_null()) out["run_mode"] = "workflow";
        if (!out.contains("access") || out["access"].is_null()) out["access"] = "private";
        return out;
    }
    }
    return Error{Errc::Invalid, "unknown document kind", "kind"};
}

Op<DocumentEnvelope> loadDocumentGenericOrLegacy(const std::shared_ptr<Client>& client, DocumentKind kind,
                                                 std::string id, Priority priority) {
    auto legacyLoad = [client, kind, id, priority]() {
        return detail::mapReply<DocumentEnvelope>(
            client->call("documents.load", {{"kind", documentKindName(kind)}, {"id", id}}, {}, {priority, {}}),
            [kind, id](Reply reply) -> Result<DocumentEnvelope> {
                Revision rev;
                if (const auto r = reply.result.find("revision"); r != reply.result.end() && r->is_object()) {
                    rev.updatedAt = jsonString(*r, "updatedAt");
                    if (const auto sv = r->find("schemaVersion"); sv != r->end() && sv->is_number_integer()) {
                        rev.schemaVersion = sv->get<int>();
                    }
                }
                return DocumentEnvelope{kind, id, std::move(rev), std::move(reply.payload)};
            });
    };
    if (!client->supports(wire::capability::kStoreGeneric)) {
        return legacyLoad();
    }
    Completion<DocumentEnvelope> done;
    auto op = done.operation();
    CallOptions opts;
    opts.priority = priority;
    opts.requireCapabilities = {std::string(wire::capability::kStoreGeneric)};
    const RawClientAdapter adapter = makeRawAdapter(*client);
    documents::detail::link(
        getRowGeneric(adapter, std::string(documentKindName(kind)), id, loadColumnsFor(kind), std::move(opts)),
        done, [client, kind, id, legacyLoad](Result<Reply> reply, const Completion<DocumentEnvelope>& out) {
            if (!reply) {
                if (isUnsupportedGenericError(reply.error())) {
                    documents::detail::link(legacyLoad(), out,
                                            [](Result<DocumentEnvelope> r, const Completion<DocumentEnvelope>& last) {
                                                last.complete(std::move(r));
                                            });
                    return;
                }
                out.complete(reply.error());
                return;
            }
            const Json row = Json::parse(detail::textOf(reply.value().payload), nullptr, false);
            if (row.is_discarded()) {
                out.complete(Error{Errc::Corrupt, "rows.get document reply is not valid JSON", {}});
                return;
            }
            if (row.is_null()) {
                out.complete(Error{Errc::NotFound, std::string(documentKindName(kind)) + " " + id + " not found", {}});
                return;
            }
            auto shaped = shapeLoadedDocumentRow(kind, client->userId(), row);
            if (!shaped) {
                out.complete(shaped.error());
                return;
            }
            out.complete(DocumentEnvelope{kind, jsonString(row, "id", id), revisionOfRow(kind, row),
                                          detail::bytesOf(shaped.value().dump())});
        });
    return op;
}

Op<DocumentEnvelope> createDocumentGenericOrLegacy(const std::shared_ptr<Client>& client,
                                                   const std::shared_ptr<Lane>& work, DocumentKind kind,
                                                   std::string projectId, Bytes input) {
    const DocumentFileSpec* spec = documentFileSpec(kind);
    if (spec == nullptr) {
        return detail::failedOp<DocumentEnvelope>(
            Error{Errc::Unsupported, "document kind has no native project file codec", "kind"});
    }
    if (!client->supports(wire::capability::kStoreGeneric) ||
        !client->supports(wire::capability::kRowsReplaceRefs)) {
        const char* missing = !client->supports(wire::capability::kStoreGeneric)
                                  ? wire::capability::kStoreGeneric.data()
                                  : wire::capability::kRowsReplaceRefs.data();
        return detail::failedOp<DocumentEnvelope>(
            Error{Errc::Unsupported, "the daemon does not advertise generic store document create", missing});
    }

    const std::string rawBody = detail::textOf(input);
    const Json body = rawBody.empty() ? Json::object() : Json::parse(rawBody, nullptr, false);
    if (body.is_discarded() || !body.is_object()) {
        return detail::failedOp<DocumentEnvelope>(Error{Errc::Invalid, "create input must be a JSON object", "body"});
    }

    auto state = std::make_shared<GenericCreateState>();
    state->client = client;
    state->work = work;
    state->kind = kind;
    state->spec = spec;
    state->id = transport::randomHex32();
    state->now = nowIso();
    state->updatedAt = nextIsoAfter(state->now);
    const std::string bodyProject = jsonString(body, "projectId", jsonString(body, "project_id"));
    state->projectId = !projectId.empty() ? projectId : (!bodyProject.empty() ? bodyProject : std::string("default"));
    if (kind == DocumentKind::Script && (state->projectId.empty() || state->projectId == "default")) {
        state->projectId = "personal:" + std::string(client->userId());
    }

    state->values = {{"id", state->id},
                     {"user_id", std::string(client->userId())},
                     {"project_id", state->projectId},
                     {"created_at", state->now},
                     {"updated_at", state->updatedAt}};
    state->fileData.id = state->id;

    switch (kind) {
    case DocumentKind::Script: {
        state->name = jsonString(body, "name", "Untitled script");
        const Json doc = body.contains("document") && body["document"].is_object()
                             ? body["document"]
                             : Json{{"cast", Json::array()}, {"sections", Json::array()}};
        if (!doc.contains("cast") || !doc["cast"].is_array() || !doc.contains("sections") || !doc["sections"].is_array()) {
            return detail::failedOp<DocumentEnvelope>(
                Error{Errc::Invalid, "script document must contain cast and sections arrays", "document"});
        }
        state->values["name"] = state->name;
        state->values["document"] = doc.dump();
        if (body.contains("timelineId") && body["timelineId"].is_string()) state->values["timeline_id"] = body["timelineId"];
        if (body.contains("storyboardId") && body["storyboardId"].is_string()) state->values["storyboard_id"] = body["storyboardId"];
        state->fileData.documentJson = state->values["document"].get<std::string>();
        state->refSourceJson = state->fileData.documentJson;
        break;
    }
    case DocumentKind::Storyboard: {
        state->name = jsonString(body, "name", "Untitled storyboard");
        const std::string docStr =
            body.contains("document") && body["document"].is_object() ? body["document"].dump() : emptyStoryboardJson();
        const Json parsedDoc = Json::parse(docStr, nullptr, false);
        if (!parsedDoc.is_object() || !parsedDoc.contains("shots") || !parsedDoc["shots"].is_array()) {
            return detail::failedOp<DocumentEnvelope>(
                Error{Errc::Invalid, "storyboard document must contain a shots array", "document"});
        }
        state->values["name"] = state->name;
        state->values["document"] = docStr;
        state->values["revision"] = 0;
        if (body.contains("timelineId") && body["timelineId"].is_string()) state->values["timeline_id"] = body["timelineId"];
        state->fileData.documentJson = docStr;
        state->refSourceJson = docStr;
        break;
    }
    case DocumentKind::JsScript: {
        state->name = jsonString(body, "name", "Untitled script");
        const Json doc = body.contains("document") && body["document"].is_object()
                             ? body["document"]
                             : Json{{"schemaVersion", 1},
                                    {"description", ""},
                                    {"code", ""},
                                    {"inputs", Json::array()},
                                    {"outputs", Json::array()},
                                    {"secrets", Json::array()},
                                    {"timeoutSeconds", 30},
                                    {"tests", Json::array()}};
        state->values["name"] = state->name;
        state->values["document"] = doc.dump();
        state->fileData.documentJson = state->values["document"].get<std::string>();
        state->refSourceJson = state->fileData.documentJson;
        break;
    }
    case DocumentKind::Application: {
        state->name = jsonString(body, "name", "Untitled app");
        const std::string desc = jsonString(body, "description");
        const Json doc = body.contains("document") && body["document"].is_object()
                             ? body["document"]
                             : Json{{"schemaVersion", 5},
                                    {"ui", {{"root", {{"props", Json::object()}}}, {"content", Json::array()}}},
                                    {"operations", Json::array()},
                                    {"resources", Json::array()},
                                    {"variables", Json::array()}};
        state->values["name"] = state->name;
        state->values["description"] = desc;
        state->values["document"] = doc.dump();
        state->fileData.description = desc;
        state->fileData.documentJson = state->values["document"].get<std::string>();
        state->refSourceJson = state->fileData.documentJson;
        break;
    }
    case DocumentKind::Timeline: {
        if (!body.contains("name") || !body["name"].is_string() || body["name"].get_ref<const std::string&>().empty()) {
            return detail::failedOp<DocumentEnvelope>(Error{Errc::Invalid, "name is required", "name"});
        }
        state->name = body["name"].get<std::string>();
        const Json doc = body.contains("document") && body["document"].is_object()
                             ? body["document"]
                             : Json{{"tracks", Json::array()}, {"clips", Json::array()}, {"markers", Json::array()}};
        if (!doc.contains("tracks") || !doc["tracks"].is_array() || !doc.contains("clips") || !doc["clips"].is_array() ||
            !doc.contains("markers") || !doc["markers"].is_array()) {
            return detail::failedOp<DocumentEnvelope>(
                Error{Errc::Invalid, "document must contain tracks, clips, and markers arrays", "document"});
        }
        const std::int64_t fps = body.value("fps", std::int64_t{30});
        const std::int64_t width = body.value("width", std::int64_t{1920});
        const std::int64_t height = body.value("height", std::int64_t{1080});
        const std::int64_t dur = body.contains("document") ? clipsDurationMs(doc) : 0;
        state->values["name"] = state->name;
        state->values["fps"] = fps;
        state->values["width"] = width;
        state->values["height"] = height;
        state->values["duration_ms"] = dur;
        state->values["document"] = doc.dump();
        state->values["revision"] = 0;
        state->values["schema_version"] = 1;
        if (body.contains("workflowId") && body["workflowId"].is_string()) state->values["workflow_id"] = body["workflowId"];
        state->fileData.fps = fps;
        state->fileData.width = width;
        state->fileData.height = height;
        state->fileData.durationMs = dur;
        state->fileData.documentJson = state->values["document"].get<std::string>();
        state->refSourceJson = state->fileData.documentJson;
        break;
    }
    case DocumentKind::ImageDocument: {
        if (!body.contains("name") || !body["name"].is_string() || body["name"].get_ref<const std::string&>().empty()) {
            return detail::failedOp<DocumentEnvelope>(Error{Errc::Invalid, "name is required", "name"});
        }
        state->name = body["name"].get<std::string>();
        const std::int64_t width = body.value("width", std::int64_t{1024});
        const std::int64_t height = body.value("height", std::int64_t{1024});
        const std::string bg = jsonString(body, "backgroundColor", "#ffffff");
        const std::string docStr = body.contains("document") && body["document"].is_object()
                                       ? body["document"].dump()
                                       : emptySketchJson(body, state->now);
        const Json parsedDoc = Json::parse(docStr, nullptr, false);
        if (!parsedDoc.is_object() || !parsedDoc.contains("sketch") || !parsedDoc["sketch"].is_object() ||
            !parsedDoc.contains("layerBindings") || !parsedDoc["layerBindings"].is_array()) {
            return detail::failedOp<DocumentEnvelope>(
                Error{Errc::Invalid, "document must contain sketch and layerBindings", "document"});
        }
        state->values["name"] = state->name;
        state->values["width"] = width;
        state->values["height"] = height;
        state->values["background_color"] = bg;
        state->values["document"] = docStr;
        state->values["revision"] = 0;
        if (body.contains("workflowId") && body["workflowId"].is_string()) {
            state->values["workflow_id"] = body["workflowId"];
            state->fileData.workflowId = body["workflowId"].get<std::string>();
        }
        Json refProj = {{"document", parsedDoc}};
        if (body.contains("thumbnailAssetId") && body["thumbnailAssetId"].is_string()) {
            state->values["thumbnail_asset_id"] = body["thumbnailAssetId"];
            refProj["thumbnail_asset_id"] = body["thumbnailAssetId"];
        }
        state->fileData.width = width;
        state->fileData.height = height;
        state->fileData.backgroundColor = bg;
        state->fileData.documentJson = docStr;
        state->refSourceJson = refProj.dump();
        break;
    }
    case DocumentKind::Workflow: {
        if (!body.contains("graph") || !body["graph"].is_object()) {
            return detail::failedOp<DocumentEnvelope>(Error{Errc::Invalid, "graph is required", "graph"});
        }
        state->name = jsonString(body, "name");
        const std::string desc = jsonString(body, "description");
        const Json tags = body.contains("tags") && body["tags"].is_array() ? body["tags"] : Json::array();
        const std::string runMode = jsonString(body, "run_mode", "workflow");
        const std::string access = jsonString(body, "access", "private");
        state->values["name"] = state->name;
        state->values["description"] = desc;
        state->values["tags"] = tags;
        state->values["graph"] = body["graph"];
        state->values["run_mode"] = runMode;
        state->values["access"] = access;
        state->values["schema_version"] = 1;
        if (body.contains("settings") && !body["settings"].is_null()) {
            state->values["settings"] = body["settings"];
            state->fileData.settingsJson = body["settings"].dump();
        }
        state->fileData.description = desc;
        state->fileData.tagsJson = tags.dump();
        state->fileData.runMode = runMode;
        state->fileData.graphJson = body["graph"].dump();
        state->refSourceJson = state->fileData.graphJson;
        break;
    }
    }

    auto op = state->completion.operation();
    state->start();
    return op;
}

// Inspects a document project file on the work lane to verify it matches `kind`'s format
// and belongs to `resolvedId` (mirroring lifecycle_store.cpp:461). Returns the SHA-256 hash
// of the inspected bytes only when ownership matches, so `files[].remove` is bound to that
// exact hash and never unlinks a replacement file belonging to another document (W3-2, W3P2-2).
// Requires an exact string `id == resolvedId`; for legacy/ID-less files (e.g. plain imported ORA),
// only accepts the file if its hash still matches the row's previously recorded `file_hash`.
std::optional<std::string> verifiedDocumentFileHashForDelete(DocumentKind kind, const fs::path& absTarget,
                                                             const std::string& resolvedId,
                                                             const std::optional<std::string>& recordedFileHash) {
    const DocumentFileSpec* spec = documentFileSpec(kind);
    if (spec == nullptr) return std::nullopt;
    std::error_code ec;
    if (fs::is_symlink(absTarget, ec) || ec || !fs::exists(absTarget, ec) || ec || fs::is_directory(absTarget, ec)) {
        return std::nullopt;
    }
    std::ifstream in(absTarget, std::ios::binary);
    if (!in) return std::nullopt;
    std::ostringstream ss;
    ss << in.rdbuf();
    if (in.bad()) return std::nullopt;
    const std::string bytes = ss.str();
    const std::string actualHash = wire::sha256Hex(bytes);

    std::string envelopeText;
    if (kind == DocumentKind::ImageDocument) {
        auto decoded = documents::decodeSketchProjectFile(bytes);
        if (!decoded) return std::nullopt;
        envelopeText = std::move(decoded).value();
    } else {
        envelopeText = bytes;
    }
    const Json parsed = Json::parse(envelopeText, nullptr, false);
    if (parsed.is_discarded() || !parsed.is_object()) return std::nullopt;
    if (jsonString(parsed, "format") != spec->format) return std::nullopt;
    const auto idIt = parsed.find("id");
    if (idIt != parsed.end() && idIt->is_string()) {
        if (idIt->get_ref<const std::string&>() != resolvedId) return std::nullopt;
        return actualHash;
    }
    // Missing or non-string envelope `id` (e.g. plain imported OpenRaster `.ora` dropped over a
    // tracked sketch): never unlink an arbitrary replacement; require an exact match against the
    // row's previously recorded `file_hash`.
    if (recordedFileHash.has_value() && !recordedFileHash->empty() && actualHash == *recordedFileHash) {
        return actualHash;
    }
    return std::nullopt;
}

bool isFileChangedConflict(const Error& err) {
    if (err.code != Errc::Conflict || err.subject.empty() || err.subject.front() != '{') return false;
    const Json data = Json::parse(err.subject, nullptr, false);
    return data.is_object() && data.contains("path") && data.contains("actualHash");
}

// Thread-safe async coordinator for W3-2 verified document deletion over `rows.write`.
// Steps run sequentially across IO completions and `work` lane inspections.
struct GenericRemoveState : std::enable_shared_from_this<GenericRemoveState> {
    std::shared_ptr<Client> client;
    std::shared_ptr<Lane> work;
    DocumentKind kind = DocumentKind::Script;
    std::string requestedId;
    Completion<void> completion;

    std::string resolvedId;
    std::string projectId;
    std::string baseAt;
    std::optional<std::string> recordedFileHash;
    std::optional<fs::path> absTarget;
    int fileRetryCount = 0;

    void start() {
        auto self = shared_from_this();
        CallOptions getOpts;
        getOpts.priority = Priority::Interactive;
        getOpts.requireCapabilities = {std::string(wire::capability::kStoreGeneric)};
        const RawClientAdapter adapter = makeRawAdapter(*client);
        documents::detail::link(
            getRowGeneric(adapter, std::string(documentKindName(kind)), requestedId,
                          Json::array({"id", "project_id", "file_path", "file_hash", "updated_at"}),
                          std::move(getOpts)),
            completion, [self](Result<Reply> got, const Completion<void>& out) {
                if (!got) {
                    out.complete(got.error());
                    return;
                }
                const Json row = Json::parse(detail::textOf(got.value().payload), nullptr, false);
                if (row.is_discarded()) {
                    out.complete(Error{Errc::Corrupt, "rows.get reply is not valid JSON", {}});
                    return;
                }
                if (row.is_null()) {
                    out.complete(Error{Errc::NotFound, std::string(documentKindName(self->kind)) + " not found", {}});
                    return;
                }
                self->resolvedId = jsonString(row, "id", self->requestedId);
                self->projectId = answeredProject(self->client->userId(), jsonString(row, "project_id"));
                self->baseAt = jsonString(row, "updated_at");
                if (const std::string h = jsonString(row, "file_hash"); !h.empty()) {
                    self->recordedFileHash = h;
                }
                const auto rel = safeRelativeKeyPath(jsonString(row, "file_path"));
                if (!rel.has_value()) {
                    self->submitDelete(Json::array());
                    return;
                }
                resolveProjectFolderAsync(
                    self->client, self->projectId,
                    [self, rel = *rel](Result<std::pair<std::string, std::optional<fs::path>>> projRes) {
                        if (!projRes) {
                            // Project folder missing/inaccessible: remove DB row without touching disk.
                            self->submitDelete(Json::array());
                            return;
                        }
                        if (!projRes.value().second.has_value()) {
                            self->submitDelete(Json::array());
                            return;
                        }
                        self->absTarget = *projRes.value().second / rel;
                        self->inspectAndSubmit();
                    });
            });
    }

    void inspectAndSubmit() {
        if (!absTarget.has_value()) {
            submitDelete(Json::array());
            return;
        }
        if (!work) {
            completion.complete(Error{Errc::Internal, "verified document file removal requires a work lane", "work"});
            return;
        }
        auto self = shared_from_this();
        auto queued = work->post(Priority::Interactive, [self](std::stop_token stop) {
            if (stop.stop_requested() || self->completion.stopToken().stop_requested()) {
                self->completion.complete(nodetool::detail::cancelled());
                return;
            }
            Json files = Json::array();
            if (const auto hash = verifiedDocumentFileHashForDelete(self->kind, *self->absTarget, self->resolvedId,
                                                                    self->recordedFileHash)) {
                files.push_back({{"remove", wire::pathUtf8(*self->absTarget)}, {"expectHash", *hash}});
            }
            if (stop.stop_requested() || self->completion.stopToken().stop_requested()) {
                self->completion.complete(nodetool::detail::cancelled());
                return;
            }
            self->submitDelete(std::move(files));
        });
        if (!queued) completion.complete(queued.error());
    }

    void submitDelete(Json files) {
        RowsWriteRequest req;
        req.mutationId = transport::randomHex32();
        req.ops = Json::array({{{"delete", std::string(documentKindName(kind))},
                                {"id", resolvedId},
                                {"expect", {{"updated_at", baseAt}}}}});
        req.files = std::move(files);
        req.events = Json::array({{{"kind", std::string(documentKindName(kind))},
                                   {"id", resolvedId},
                                   {"projectId", projectId},
                                   {"change", "deleted"}}});
        CallOptions wOpts;
        wOpts.priority = Priority::Interactive;
        wOpts.requireCapabilities = {std::string(wire::capability::kStoreGeneric)};
        auto self = shared_from_this();
        documents::detail::link(
            rowsWrite(*client, std::move(req), std::move(wOpts)), completion,
            [self](Result<RowsWriteReply> written, const Completion<void>& last) {
                if (!written) {
                    // If the file changed between ownership inspection and commit, re-verify on the
                    // work lane so a replacement file belonging to another document is never unlinked.
                    if (isFileChangedConflict(written.error()) && self->absTarget.has_value() &&
                        self->fileRetryCount < 2) {
                        ++self->fileRetryCount;
                        self->inspectAndSubmit();
                        return;
                    }
                    last.complete(written.error());
                    return;
                }
                last.complete(Result<void>());
            });
    }
};

Op<void> removeDocumentGenericOrLegacy(const std::shared_ptr<Client>& client, const std::shared_ptr<Lane>& work,
                                       DocumentKind kind, std::string id) {
    if (!client->supports(wire::capability::kStoreGeneric)) {
        return detail::failedOp<void>(Error{Errc::Unsupported,
                                            "the daemon does not advertise generic store document remove",
                                            std::string(wire::capability::kStoreGeneric)});
    }
    auto state = std::make_shared<GenericRemoveState>();
    state->client = client;
    state->work = work;
    state->kind = kind;
    state->requestedId = std::move(id);
    auto op = state->completion.operation();
    state->start();
    return op;
}

std::optional<Op<Bytes>> tryCallSettingsGeneric(const RawClientAdapter& adapter, std::string_view method,
                                                std::string_view inputJson, Priority priority) {
    if (!adapter.call || !adapter.supports || !adapter.supports(wire::capability::kStoreGeneric)) return std::nullopt;
    if (!method.starts_with("settings.")) return std::nullopt;
    if (method == "settings.list") {
        return settingsListGeneric(adapter, priority);
    }
    const Json input = inputJson.empty() ? Json::object() : Json::parse(inputJson, nullptr, false);
    if (input.is_discarded() || !input.is_object()) {
        return detail::failedOp<Bytes>(Error{Errc::Invalid, "settings input must be a JSON object", "input"});
    }
    if (method == "settings.get") return settingsGetGeneric(adapter, input, priority);
    if (method == "settings.update") return settingsUpdateGeneric(adapter, input, priority);
    if (method == "settings.delete") return settingsDeleteGeneric(adapter, input, priority);
    if (method == "settings.toolRules") return settingsToolRulesGeneric(adapter, priority);
    if (method == "settings.setToolRule") return settingsSetToolRuleGeneric(adapter, input, priority);
    return std::nullopt;
}

std::optional<Op<Bytes>> tryCallSettingsGeneric(const std::shared_ptr<Client>& client, std::string_view method,
                                                std::string_view inputJson, Priority priority) {
    if (!client) return std::nullopt;
    return tryCallSettingsGeneric(makeRawAdapter(*client), method, inputJson, priority);
}

std::optional<Op<Bytes>> tryCallChatGeneric(const RawClientAdapter& adapter, std::string_view method,
                                            const std::string& inputJson, Priority priority) {
    if (method != "threads.create" && method != "threads.update" && method != "threads.remove" &&
        method != "threads.delete" && method != "messages.create") {
        return std::nullopt;
    }
    if (!adapter.supports || !adapter.supports(wire::capability::kStoreGeneric)) {
        return std::nullopt;
    }
    const Json input = inputJson.empty() ? Json::object() : Json::parse(inputJson, nullptr, false);
    if (input.is_discarded() || !input.is_object()) {
        return detail::failedOp<Bytes>(Error{Errc::Invalid, std::string(method) + " expects a JSON object", {}});
    }

    auto makeWriteCall = [adapter, priority](Json ops, Json events) {
        const std::string mutId = transport::randomHex32();
        Json body = {{"mutationId", mutId}, {"ops", std::move(ops)}, {"events", std::move(events)}};
        CallOptions opts;
        opts.priority = priority;
        opts.requireCapabilities = {std::string(wire::capability::kStoreGeneric)};
        return adapter.call("rows.write", {{"mutationId", mutId}}, detail::bytesOf(body.dump()), std::move(opts));
    };

    if (method == "threads.create") {
        const std::string kind = jsonString(input, "kind", "chat");
        if (kind != "chat" && kind != "create") {
            return detail::failedOp<Bytes>(Error{Errc::Invalid, "threads.create kind must be chat or create", "kind"});
        }
        const std::string id = jsonString(input, "id", transport::randomHex32());
        const std::string projectId = jsonString(input, "project_id", jsonString(input, "projectId", "default"));
        const std::string title = jsonString(input, "title", "New Thread");
        const std::string now = nowIso();
        Json values = {{"id", id},
                       {"user_id", adapter.userId},
                       {"project_id", projectId},
                       {"workflow_id", input.contains("workflow_id") && input["workflow_id"].is_string()
                                           ? input["workflow_id"]
                                           : Json(nullptr)},
                       {"title", title},
                       {"kind", kind},
                       {"created_at", now},
                       {"updated_at", now}};
        Json ops = Json::array({{{"put", "thread"}, {"values", values}}});
        Json events = Json::array({{{"kind", "thread"},
                                    {"id", id},
                                    {"projectId", answeredProject(adapter.userId, projectId)},
                                    {"change", "created"},
                                    {"revision", {{"updatedAt", now}}}}});
        Completion<Bytes> done;
        auto op = done.operation();
        documents::detail::link(makeWriteCall(std::move(ops), std::move(events)), done,
                                [fallback = std::move(values)](Result<Reply> r, const Completion<Bytes>& out) {
                                    if (!r) {
                                        out.complete(r.error());
                                        return;
                                    }
                                    const Json body = Json::parse(detail::textOf(r.value().payload), nullptr, false);
                                    if (body.is_object() && body.contains("results") && body["results"].is_array() &&
                                        !body["results"].empty()) {
                                        out.complete(detail::bytesOf(body["results"][0].dump()));
                                    } else {
                                        out.complete(detail::bytesOf(fallback.dump()));
                                    }
                                });
        return op;
    }

    if (method == "threads.update") {
        const std::string id = jsonString(input, "id");
        const std::string title = jsonString(input, "title");
        if (id.empty() || title.empty()) {
            return detail::failedOp<Bytes>(Error{Errc::Invalid, "threads.update needs id and title", {}});
        }
        Completion<Bytes> done;
        auto op = done.operation();
        CallOptions getOpts;
        getOpts.priority = priority;
        getOpts.requireCapabilities = {std::string(wire::capability::kStoreGeneric)};
        documents::detail::link(
            getRowGeneric(adapter, "thread", id, Json::array({"id", "project_id", "updated_at"}), std::move(getOpts)),
            done,
            [adapter, makeWriteCall, id, title](Result<Reply> got, const Completion<Bytes>& out) {
                if (!got) {
                    out.complete(got.error());
                    return;
                }
                const Json row = Json::parse(detail::textOf(got.value().payload), nullptr, false);
                if (row.is_discarded() || row.is_null() || !row.is_object()) {
                    out.complete(Error{Errc::NotFound, "Thread not found", "id"});
                    return;
                }
                const std::string resolvedId = jsonString(row, "id", id);
                const std::string projectId = jsonString(row, "project_id", "default");
                const std::string baseAt = jsonString(row, "updated_at");
                const std::string nextAt = nextIsoAfter(baseAt);
                Json patchOp = {{"patch", "thread"},
                                {"id", resolvedId},
                                {"set", {{"title", title}, {"updated_at", nextAt}}}};
                if (!baseAt.empty()) patchOp["expect"] = {{"updated_at", baseAt}};
                Json events = Json::array({{{"kind", "thread"},
                                            {"id", resolvedId},
                                            {"projectId", answeredProject(adapter.userId, projectId)},
                                            {"change", "updated"},
                                            {"revision", {{"updatedAt", nextAt}}}}});
                documents::detail::link(
                    makeWriteCall(Json::array({std::move(patchOp)}), std::move(events)), out,
                    [row, title, nextAt](Result<Reply> r, const Completion<Bytes>& nextOut) {
                        if (!r) {
                            nextOut.complete(r.error());
                            return;
                        }
                        const Json body = Json::parse(detail::textOf(r.value().payload), nullptr, false);
                        if (body.is_object() && body.contains("results") && body["results"].is_array() &&
                            !body["results"].empty()) {
                            nextOut.complete(detail::bytesOf(body["results"][0].dump()));
                        } else {
                            Json merged = row;
                            merged["title"] = title;
                            merged["updated_at"] = nextAt;
                            nextOut.complete(detail::bytesOf(merged.dump()));
                        }
                    });
            });
        return op;
    }

    if (method == "threads.remove" || method == "threads.delete") {
        const std::string id = jsonString(input, "id");
        if (id.empty()) {
            return detail::failedOp<Bytes>(Error{Errc::Invalid, "threads.remove needs id", "id"});
        }
        Completion<Bytes> done;
        auto op = done.operation();
        CallOptions getOpts;
        getOpts.priority = priority;
        getOpts.requireCapabilities = {std::string(wire::capability::kStoreGeneric)};
        documents::detail::link(
            getRowGeneric(adapter, "thread", id, Json::array({"id", "project_id", "updated_at"}), std::move(getOpts)),
            done,
            [adapter, makeWriteCall, id](Result<Reply> got, const Completion<Bytes>& out) {
                if (!got) {
                    out.complete(got.error());
                    return;
                }
                const Json row = Json::parse(detail::textOf(got.value().payload), nullptr, false);
                if (row.is_discarded() || row.is_null() || !row.is_object()) {
                    out.complete(detail::bytesOf(Json{{"ok", true}}.dump()));
                    return;
                }
                const std::string resolvedId = jsonString(row, "id", id);
                const std::string projectId = jsonString(row, "project_id", "default");
                const std::string baseAt = jsonString(row, "updated_at");
                Json delOp = {{"delete", "thread"}, {"id", resolvedId}};
                if (!baseAt.empty()) delOp["expect"] = {{"updated_at", baseAt}};
                Json events = Json::array({{{"kind", "thread"},
                                            {"id", resolvedId},
                                            {"projectId", answeredProject(adapter.userId, projectId)},
                                            {"change", "deleted"}}});
                documents::detail::link(makeWriteCall(Json::array({std::move(delOp)}), std::move(events)), out,
                                        [](Result<Reply> r, const Completion<Bytes>& nextOut) {
                                            if (!r) nextOut.complete(r.error());
                                            else nextOut.complete(detail::bytesOf(Json{{"ok", true}}.dump()));
                                        });
            });
        return op;
    }

    // messages.create
    const std::string role = jsonString(input, "role");
    if (role.empty()) {
        return detail::failedOp<Bytes>(Error{Errc::Invalid, "messages.create requires a role", "role"});
    }
    const std::string rawThreadId = jsonString(input, "thread_id");
    const bool ensureThread = input.value("ensure_thread", false);
    const Json workflowId =
        input.contains("workflow_id") && input["workflow_id"].is_string() && !input["workflow_id"].get_ref<const std::string&>().empty()
            ? input["workflow_id"]
            : Json(nullptr);

    // Thread-safe: atomic `settled` guards one-shot completion of `done` and gate `release`.
    // Each async stage runs sequentially for a single message create under MessageCreateGate.
    // Shared ownership: async callback stages (get/list/write) and error paths share the job handle.
    struct MessageCreateJob : std::enable_shared_from_this<MessageCreateJob> {
        RawClientAdapter adapter;
        Json input;
        std::string role;
        std::string rawThreadId;
        bool ensureThread = false;
        Json workflowId;
        Priority priority = Priority::Default;
        Completion<Bytes> done;
        std::function<void()> release;
        std::atomic<bool> settled{false};

        // Per-stage state populated strictly in sequence (get -> list -> write).
        std::string threadId;
        std::string threadProjectId;
        std::optional<Json> createThreadOp;
        Json writeValues;
        std::string writeCreatedAt;
        std::string writePubProject;

        MessageCreateJob(RawClientAdapter adapterIn, Json inputIn, std::string roleIn, std::string rawThreadIdIn,
                         bool ensureThreadIn, Json workflowIdIn, Priority priorityIn, Completion<Bytes> doneIn)
            : adapter(std::move(adapterIn)),
              input(std::move(inputIn)),
              role(std::move(roleIn)),
              rawThreadId(std::move(rawThreadIdIn)),
              ensureThread(ensureThreadIn),
              workflowId(std::move(workflowIdIn)),
              priority(priorityIn),
              done(std::move(doneIn)) {}
        MessageCreateJob(const MessageCreateJob&) = delete;
        MessageCreateJob& operator=(const MessageCreateJob&) = delete;

        void finish(Result<Bytes> result) noexcept {
            if (settled.exchange(true, std::memory_order_acq_rel)) return;
            try {
                done.complete(std::move(result));
            } catch (const std::exception& error) {
                std::fprintf(stderr, "nodetool::daemon: messages.create complete threw: %s\n", error.what());
            } catch (...) {
                std::fprintf(stderr, "nodetool::daemon: messages.create complete threw an unknown exception\n");
            }
            auto rel = std::move(release);
            if (rel) {
                try {
                    rel();
                } catch (const std::exception& error) {
                    std::fprintf(stderr, "nodetool::daemon: messages.create release threw: %s\n", error.what());
                } catch (...) {
                    std::fprintf(stderr, "nodetool::daemon: messages.create release threw an unknown exception\n");
                }
            }
        }

        void failFromException(const char* detail) noexcept {
            try {
                std::string message = "messages.create failed";
                if (detail != nullptr && detail[0] != '\0') {
                    message += ": ";
                    message += detail;
                }
                finish(Error{Errc::Internal, std::move(message), {}});
            } catch (...) {
                finish(Error{Errc::Internal, {}, {}});
            }
        }

        ~MessageCreateJob() {
            if (!settled.exchange(true, std::memory_order_acq_rel)) {
                try {
                    done.complete(Error{Errc::Internal, "messages.create abandoned before completion", {}});
                } catch (const std::exception& error) {
                    std::fprintf(stderr, "nodetool::daemon: messages.create destructor complete threw: %s\n",
                                 error.what());
                } catch (...) {
                    std::fprintf(stderr,
                                 "nodetool::daemon: messages.create destructor complete threw an unknown exception\n");
                }
                auto rel = std::move(release);
                if (rel) {
                    try {
                        rel();
                    } catch (const std::exception& error) {
                        std::fprintf(stderr, "nodetool::daemon: messages.create destructor release threw: %s\n",
                                     error.what());
                    } catch (...) {
                        std::fprintf(
                            stderr,
                            "nodetool::daemon: messages.create destructor release threw an unknown exception\n");
                    }
                }
            }
        }

        Op<Reply> callRowsWrite(Json ops, Json events) const {
            const std::string mutId = transport::randomHex32();
            Json body = {{"mutationId", mutId}, {"ops", std::move(ops)}, {"events", std::move(events)}};
            CallOptions opts;
            opts.priority = priority;
            opts.requireCapabilities = {std::string(wire::capability::kStoreGeneric)};
            return adapter.call("rows.write", {{"mutationId", mutId}}, detail::bytesOf(body.dump()), std::move(opts));
        }

        void writeMsg(std::string createdAt) noexcept {
            try {
                if (done.stopToken().stop_requested()) {
                    finish(Error{Errc::Cancelled, "operation cancelled", {}});
                    return;
                }
                // Advance past the client's monotonic floor so even if a prior rows.write timed out
                // locally while still committing on the daemon, the next message never collides or
                // inverts created_at after reading a stale max(created_at) from rows.list.
                if (adapter.messageCreatedAtFloor) {
                    const std::string floor = adapter.messageCreatedAtFloor({});
                    if (!floor.empty() && createdAt <= floor) {
                        createdAt = nextIsoAfter(floor);
                    }
                }
                const std::string requestedId = jsonString(input, "id");
                const std::string msgId = isHex32Lower(requestedId) ? requestedId : transport::randomHex32();
                Json values = {{"id", msgId},
                               {"user_id", adapter.userId},
                               {"thread_id", threadId},
                               {"role", role},
                               {"content", input.contains("content") ? input["content"] : Json(nullptr)},
                               {"created_at", createdAt}};
                for (const char* field : {"name", "tool_calls", "tool_call_id", "input_files", "output_files", "provider",
                                          "model", "cost", "workflow_id", "graph", "tools", "collections", "agent_mode",
                                          "help_mode", "agent_execution_id", "execution_event_type", "workflow_target",
                                          "media_generation", "provider_session", "turn_context"}) {
                    if (input.contains(field)) values[field] = input[field];
                }
                Json ops = Json::array();
                Json events = Json::array();
                const std::string pubProject = answeredProject(adapter.userId, threadProjectId);
                if (createThreadOp.has_value()) {
                    ops.push_back(*createThreadOp);
                    events.push_back(
                        {{"kind", "thread"}, {"id", threadId}, {"projectId", pubProject}, {"change", "created"}});
                }
                ops.push_back({{"put", "message"}, {"values", values}});
                events.push_back({{"kind", "message"}, {"id", msgId}, {"projectId", pubProject}, {"change", "created"}});
                if (done.stopToken().stop_requested()) {
                    finish(Error{Errc::Cancelled, "operation cancelled", {}});
                    return;
                }
                if (adapter.messageCreatedAtFloor) {
                    (void)adapter.messageCreatedAtFloor(createdAt);
                }
                writeValues = std::move(values);
                writeCreatedAt = std::move(createdAt);
                writePubProject = pubProject;
                // Do not link outer `done` cancellation to `rows.write`: cancelling the outer Op
                // must not release MessageCreateGate before the daemon settles an in-flight write,
                // because the daemon lets running writes commit and the next queued messages.create
                // would otherwise read a stale max(created_at).
                auto writeOp = callRowsWrite(std::move(ops), std::move(events));
                auto self = shared_from_this();
                (void)std::move(writeOp).forward([self](Result<Reply> r) { self->onWriteSettled(std::move(r)); });
            } catch (const std::exception& error) {
                failFromException(error.what());
            } catch (...) {
                failFromException(nullptr);
            }
        }

        void onWriteSettled(Result<Reply> r) noexcept {
            try {
                if (!r) {
                    finish(r.error());
                    return;
                }
                Json written = writeValues;
                const Json body = Json::parse(detail::textOf(r.value().payload), nullptr, false);
                if (body.is_object() && body.contains("results") && body["results"].is_array() &&
                    !body["results"].empty() && body["results"].back().is_object()) {
                    written = body["results"].back();
                }
                written["type"] = "message";
                written["updated_at"] = jsonString(written, "created_at", writeCreatedAt);
                written["project_id"] = writePubProject;
                finish(detail::bytesOf(written.dump()));
            } catch (const std::exception& error) {
                failFromException(error.what());
            } catch (...) {
                failFromException(nullptr);
            }
        }

        void finishCreate(std::string resolvedThreadId, std::string resolvedProjectId,
                          std::optional<Json> resolvedThreadOp) noexcept {
            try {
                if (done.stopToken().stop_requested()) {
                    finish(Error{Errc::Cancelled, "operation cancelled", {}});
                    return;
                }
                threadId = std::move(resolvedThreadId);
                threadProjectId = std::move(resolvedProjectId);
                createThreadOp = std::move(resolvedThreadOp);
                if (createThreadOp.has_value()) {
                    writeMsg(nowIso());
                    return;
                }
                CallOptions listOpts;
                listOpts.priority = priority;
                listOpts.requireCapabilities = {std::string(wire::capability::kStoreGeneric)};
                Json listParams = {{"kind", "message"},
                                   {"where", Json::array({{{"column", "thread_id"}, {"op", "="}, {"value", threadId}}})},
                                   {"order", Json::array({{{"column", "created_at"}, {"direction", "desc"}}})},
                                   {"columns", Json::array({"created_at"})},
                                   {"limit", 1}};
                if (done.stopToken().stop_requested()) {
                    finish(Error{Errc::Cancelled, "operation cancelled", {}});
                    return;
                }
                auto listOp = adapter.call("rows.list", std::move(listParams), {}, std::move(listOpts));
                auto self = shared_from_this();
                documents::detail::link(std::move(listOp), done, [self](Result<Reply> listed, const Completion<Bytes>&) {
                    self->onListed(std::move(listed));
                });
            } catch (const std::exception& error) {
                failFromException(error.what());
            } catch (...) {
                failFromException(nullptr);
            }
        }

        void onListed(Result<Reply> listed) noexcept {
            try {
                if (!listed) {
                    finish(listed.error());
                    return;
                }
                if (done.stopToken().stop_requested()) {
                    finish(Error{Errc::Cancelled, "operation cancelled", {}});
                    return;
                }
                std::string createdAt = nowIso();
                const Json page = Json::parse(detail::textOf(listed.value().payload), nullptr, false);
                if (page.is_object() && page.contains("rows") && page["rows"].is_array() && !page["rows"].empty() &&
                    page["rows"][0].is_object()) {
                    const std::string lastAt = jsonString(page["rows"][0], "created_at");
                    if (!lastAt.empty()) createdAt = nextIsoAfter(lastAt);
                }
                writeMsg(std::move(createdAt));
            } catch (const std::exception& error) {
                failFromException(error.what());
            } catch (...) {
                failFromException(nullptr);
            }
        }

        void onThreadRow(Result<Reply> got) noexcept {
            try {
                if (!got) {
                    finish(got.error());
                    return;
                }
                if (done.stopToken().stop_requested()) {
                    finish(Error{Errc::Cancelled, "operation cancelled", {}});
                    return;
                }
                const Json row = Json::parse(detail::textOf(got.value().payload), nullptr, false);
                if (!row.is_discarded() && row.is_object()) {
                    finishCreate(jsonString(row, "id", rawThreadId), jsonString(row, "project_id", "default"),
                                 std::nullopt);
                    return;
                }
                if (!ensureThread) {
                    finish(Error{Errc::NotFound, "Thread not found: " + rawThreadId, "thread_id"});
                    return;
                }
                const std::string now = nowIso();
                Json threadOp = {{"put", "thread"},
                                 {"values",
                                  {{"id", rawThreadId},
                                   {"user_id", adapter.userId},
                                   {"project_id", "default"},
                                   {"workflow_id", workflowId},
                                   {"title", "New Thread"},
                                   {"kind", "chat"},
                                   {"created_at", now},
                                   {"updated_at", now}}}};
                finishCreate(rawThreadId, "default", std::move(threadOp));
            } catch (const std::exception& error) {
                failFromException(error.what());
            } catch (...) {
                failFromException(nullptr);
            }
        }

        void start(std::function<void()> releaseIn) noexcept {
            release = std::move(releaseIn);
            try {
                if (done.stopToken().stop_requested()) {
                    finish(Error{Errc::Cancelled, "operation cancelled", {}});
                    return;
                }
                if (rawThreadId.empty()) {
                    const std::string newThreadId = transport::randomHex32();
                    const std::string now = nowIso();
                    Json threadOp = {{"put", "thread"},
                                     {"values",
                                      {{"id", newThreadId},
                                       {"user_id", adapter.userId},
                                       {"project_id", "default"},
                                       {"workflow_id", workflowId},
                                       {"title", "New Thread"},
                                       {"kind", "chat"},
                                       {"created_at", now},
                                       {"updated_at", now}}}};
                    finishCreate(newThreadId, "default", std::move(threadOp));
                    return;
                }

                CallOptions getOpts;
                getOpts.priority = priority;
                getOpts.requireCapabilities = {std::string(wire::capability::kStoreGeneric)};
                if (done.stopToken().stop_requested()) {
                    finish(Error{Errc::Cancelled, "operation cancelled", {}});
                    return;
                }
                auto getOp =
                    getRowGeneric(adapter, "thread", rawThreadId, Json::array({"id", "project_id"}), std::move(getOpts));
                auto self = shared_from_this();
                documents::detail::link(std::move(getOp), done, [self](Result<Reply> got, const Completion<Bytes>&) {
                    self->onThreadRow(std::move(got));
                });
            } catch (const std::exception& error) {
                failFromException(error.what());
            } catch (...) {
                failFromException(nullptr);
            }
        }
    };

    Completion<Bytes> done;
    auto op = done.operation();
    // Serialize `messages.create` per client so back-to-back calls (e.g., assistant tool_calls
    // followed immediately by tool result) cannot overlap `rows.list` on the server read pool
    // and collide or invert their `created_at` timestamps.
    // Shared ownership: async callback stages (get/list/write) and error paths share the job handle.
    auto job = std::make_shared<MessageCreateJob>(adapter, input, role, rawThreadId, ensureThread, workflowId, priority,
                                                  done);
    auto startCreate = [job](std::function<void()> release) { job->start(std::move(release)); };
    if (adapter.enqueueMessageCreate) {
        adapter.enqueueMessageCreate(std::move(startCreate));
    } else {
        startCreate([] {});
    }
    return op;
}

Op<Reply> callGenericOrLegacy(const std::shared_ptr<Client>& client, const std::shared_ptr<Lane>& work,
                              std::string method, Json params, Bytes payload, CallOptions options) {
    if (!client) return detail::failedOp<Reply>(Error{Errc::Cancelled, "daemon client is null", {}});
    if (!client->supports(wire::capability::kStoreGeneric)) {
        return client->call(std::move(method), std::move(params), std::move(payload), std::move(options));
    }

    if (method == "documents.create" && client->supports(wire::capability::kRowsReplaceRefs)) {
        const auto kind = documentKindFromName(jsonString(params, "kind"));
        if (kind.has_value()) {
            Bytes body = payload.empty() ? detail::bytesOf(params.value("body", Json::object()).dump()) : std::move(payload);
            Completion<Reply> done;
            auto op = done.operation();
            documents::detail::link(
                createDocumentGenericOrLegacy(client, work, *kind, jsonString(params, "projectId"), std::move(body)),
                done, [](Result<DocumentEnvelope> env, const Completion<Reply>& out) {
                    if (!env) {
                        out.complete(env.error());
                        return;
                    }
                    Json res = {{"id", env.value().id},
                                {"revision",
                                 {{"updatedAt", env.value().revision.updatedAt},
                                  {"schemaVersion", env.value().revision.schemaVersion}}}};
                    out.complete(Reply{std::move(res), std::move(env.value().body)});
                });
            return op;
        }
    }
    if (method == "documents.rename") {
        return documentRenameGeneric(client, params);
    }

    // Dispatch T6 methods onto generic rows.* helpers.
    if (method == "documents.remove") {
        const auto kind = documentKindFromName(jsonString(params, "kind"));
        const std::string id = jsonString(params, "id");
        if (kind.has_value() && !id.empty()) {
            Completion<Reply> done;
            auto op = done.operation();
            documents::detail::link(removeDocumentGenericOrLegacy(client, work, *kind, id), done,
                                    [](Result<void> r, const Completion<Reply>& out) {
                                        if (!r) out.complete(r.error());
                                        else out.complete(Reply{Json{{"deleted", true}}, detail::bytesOf(R"({"deleted":true})")});
                                    });
            return op;
        }
    }
    if (method == "workflows.remove") {
        const std::string id = jsonString(params, "id");
        if (!id.empty()) {
            Completion<Reply> done;
            auto op = done.operation();
            documents::detail::link(removeDocumentGenericOrLegacy(client, work, DocumentKind::Workflow, id), done,
                                    [](Result<void> r, const Completion<Reply>& out) {
                                        if (!r) out.complete(r.error());
                                        else out.complete(Reply{Json{{"deleted", true}}, detail::bytesOf(R"({"deleted":true})")});
                                    });
            return op;
        }
    }
    if (method == "workflows.create" && client->supports(wire::capability::kRowsReplaceRefs)) {
        Bytes body = payload.empty() ? detail::bytesOf(params.dump()) : std::move(payload);
        Completion<Reply> done;
        auto op = done.operation();
        documents::detail::link(
            createDocumentGenericOrLegacy(client, work, DocumentKind::Workflow, jsonString(params, "project_id"),
                                          std::move(body)),
            done, [](Result<DocumentEnvelope> env, const Completion<Reply>& out) {
                if (!env) out.complete(env.error());
                else out.complete(Reply{Json{{"id", env.value().id}}, std::move(env.value().body)});
            });
        return op;
    }
    if (method == "documents.versions") {
        const auto kind = documentKindFromName(jsonString(params, "kind"));
        const std::string id = jsonString(params, "id");
        if (kind.has_value() && !id.empty()) {
            Completion<Reply> done;
            auto op = done.operation();
            documents::detail::link(documentVersions(*client, *kind, id), done,
                                    [](Result<Bytes> b, const Completion<Reply>& out) {
                                        if (!b) out.complete(b.error());
                                        else out.complete(Reply{Json::object(), std::move(b).value()});
                                    });
            return op;
        }
    }
    if (method == "documents.version") {
        const auto kind = documentKindFromName(jsonString(params, "kind"));
        const std::string id = jsonString(params, "id");
        if (kind.has_value() && !id.empty() && params.contains("version") && params["version"].is_number_integer()) {
            Completion<Reply> done;
            auto op = done.operation();
            documents::detail::link(documentVersion(*client, *kind, id, params["version"].get<int>()), done,
                                    [](Result<Bytes> b, const Completion<Reply>& out) {
                                        if (!b) out.complete(b.error());
                                        else out.complete(Reply{Json::object(), std::move(b).value()});
                                    });
            return op;
        }
    }
    if (method == "documents.createVersion") {
        const auto kind = documentKindFromName(jsonString(params, "kind"));
        const std::string id = jsonString(params, "id");
        if (kind.has_value() && !id.empty()) {
            std::optional<std::string> name;
            if (const auto it = params.find("name"); it != params.end() && it->is_string()) {
                name = it->get<std::string>();
            }
            return createDocumentVersion(*client, *kind, id, std::move(name));
        }
    }
    if (method == "documents.renameVersion") {
        const auto kind = documentKindFromName(jsonString(params, "kind"));
        const std::string id = jsonString(params, "id");
        if (kind.has_value() && !id.empty() && params.contains("version") && params["version"].is_number_integer()) {
            std::optional<std::string> name;
            if (const auto it = params.find("name"); it != params.end() && it->is_string()) {
                name = it->get<std::string>();
            }
            return renameDocumentVersion(*client, *kind, id, params["version"].get<int>(), std::move(name));
        }
    }
    if (method == "documents.deleteVersion") {
        const auto kind = documentKindFromName(jsonString(params, "kind"));
        const std::string id = jsonString(params, "id");
        if (kind.has_value() && !id.empty() && params.contains("version") && params["version"].is_number_integer()) {
            return deleteDocumentVersion(*client, *kind, id, params["version"].get<int>());
        }
    }
    if (method == "documents.restoreVersion") {
        const auto kind = documentKindFromName(jsonString(params, "kind"));
        const std::string id = jsonString(params, "id");
        if (kind.has_value() && !id.empty() && params.contains("version") && params["version"].is_number_integer()) {
            return restoreDocumentVersion(*client, *kind, id, params["version"].get<int>(),
                                          jsonString(params, "editingInstance"));
        }
    }
    if (method == "projects.create") {
        if (client->supports(wire::capability::kProjectsCreate)) {
            Json effectiveParams = std::move(params);
            Bytes effectivePayload = std::move(payload);
            if ((!effectiveParams.is_object() || effectiveParams.empty()) && !effectivePayload.empty()) {
                const Json parsed = Json::parse(detail::textOf(effectivePayload), nullptr, false);
                if (parsed.is_object()) {
                    effectiveParams = parsed;
                    effectivePayload = {};
                }
            }
            return client->call(std::move(method), std::move(effectiveParams), std::move(effectivePayload),
                                std::move(options));
        }
        return projectCreateGeneric(client, params);
    }
    if (method == "projects.update") return projectUpdateGeneric(client, params);
    if (method == "projects.remove") return projectRemoveGeneric(client, params);
    if (method == "projects.assignDocument") return assignDocumentGeneric(client, params);
    if (method == "assets.createFolder") return assetCreateFolderGeneric(client, params);
    if (method == "assets.updateMetadata") return assetUpdateMetadataGeneric(client, params);
    if (method == "assets.delete") return assetDeleteGeneric(client, params);
    if (method == "threads.create" || method == "threads.update" || method == "threads.remove" ||
        method == "threads.delete" || method == "messages.create") {
        const std::string bodyStr = payload.empty() ? params.dump() : detail::textOf(payload);
        if (auto chatOp = tryCallChatGeneric(makeRawAdapter(*client), method, bodyStr, options.priority)) {
            Completion<Reply> done;
            auto op = done.operation();
            documents::detail::link(std::move(*chatOp), done, [](Result<Bytes> b, const Completion<Reply>& out) {
                if (!b) out.complete(b.error());
                else out.complete(Reply{Json::object(), std::move(b).value()});
            });
            return op;
        }
    }
    if (method.starts_with("settings.")) {
        const std::string bodyStr = payload.empty() ? params.dump() : detail::textOf(payload);
        if (auto settingsOp = tryCallSettingsGeneric(client, method, bodyStr, options.priority)) {
            Completion<Reply> done;
            auto op = done.operation();
            documents::detail::link(std::move(*settingsOp), done, [](Result<Bytes> b, const Completion<Reply>& out) {
                if (!b) out.complete(b.error());
                else out.complete(Reply{Json::object(), std::move(b).value()});
            });
            return op;
        }
    }
    return client->call(std::move(method), std::move(params), std::move(payload), std::move(options));
}

ModuleCall Client::moduleCall() const {
    const RawClientAdapter adapter = makeRawAdapter(*this);
    return [adapter](std::string procedure, std::string input, Priority priority) {
        if (auto genericOp = tryCallSettingsGeneric(adapter, procedure, input, priority)) {
            return std::move(*genericOp);
        }
        if (auto chatOp = tryCallChatGeneric(adapter, procedure, input, priority)) {
            return std::move(*chatOp);
        }
        Completion<Bytes> out;
        auto op = out.operation();
        documents::detail::link(
            adapter.call(std::move(procedure), Json::object(), detail::bytesOf(input), {priority, {}}), out,
            [](Result<Reply> reply, const Completion<Bytes>& done) {
                if (!reply) done.complete(reply.error());
                else done.complete(std::move(reply).value().payload);
            });
        return op;
    };
}

} // namespace nodetool::daemon
