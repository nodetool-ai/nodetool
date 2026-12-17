#include <nodetool/rows/typed.h>

#include <nodetool/protocol/generated/assets_codecs.h>
#include <nodetool/protocol/generated/jobs_codecs.h>
#include <nodetool/protocol/generated/messages_codecs.h>
#include <nodetool/protocol/generated/projects_codecs.h>
#include <nodetool/protocol/generated/threads_codecs.h>
#include <nodetool/protocol/generated/workflows_codecs.h>

#include <nlohmann/json.hpp>

#include <exception>
#include <string>
#include <string_view>
#include <utility>

namespace nodetool::rows {
namespace {

using Json = nlohmann::json;

std::string_view viewAsString(std::span<const std::byte> bytes) noexcept {
    if (bytes.empty()) return {};
    return {reinterpret_cast<const char*>(bytes.data()), bytes.size()};  // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): UTF-8 JSON bytes
}

Result<Json> parseJsonValue(std::string_view json, std::string_view label) {
    Json parsed = Json::parse(json, nullptr, false);
    if (parsed.is_discarded()) {
        return Error{Errc::Corrupt, std::string(label) + " payload is not valid JSON", {}};
    }
    if (parsed.is_null()) {
        return Error{Errc::NotFound, std::string(label) + " not found", {}};
    }
    return parsed;
}

Result<Json> parseJsonObject(std::string_view json, std::string_view label) {
    auto parsed = parseJsonValue(json, label);
    if (!parsed) return parsed.error();
    if (!parsed.value().is_object()) {
        return Error{Errc::Corrupt, std::string(label) + " payload is not a JSON object", {}};
    }
    return parsed;
}

// Normalizes LocalRows snake_case Project model rows into ProjectResponse camelCase fields
// while keeping already-camelCase ServerRows / FakeRows payloads untouched.
void normalizeProjectObject(Json& obj) {
    if (!obj.is_object()) return;
    auto promote = [&](const char* snake, const char* camel) {
        if (!obj.contains(camel)) {
            if (auto it = obj.find(snake); it != obj.end()) {
                obj[camel] = std::move(*it);
                obj.erase(it);
            }
        }
    };
    promote("archived_at", "archivedAt");
    promote("thread_id", "threadId");
    promote("created_at", "createdAt");
    promote("updated_at", "updatedAt");
    if (!obj.contains("isPersonal")) {
        if (auto it = obj.find("is_personal"); it != obj.end() && it->is_boolean()) {
            obj["isPersonal"] = it->get<bool>();
            obj.erase(it);
        } else if (auto kindIt = obj.find("kind"); kindIt != obj.end() && kindIt->is_string()) {
            obj["isPersonal"] = (kindIt->get_ref<const std::string&>() == "personal");
        }
    }
}

// Normalizes LocalRows Message model rows into MessageResponse defaults matching
// packages/websocket/src/trpc/routers/messages.ts (`toMessageResponse`):
// `type` defaults to "message" and `updated_at` defaults to `created_at` when missing/null/empty.
void normalizeMessageObject(Json& obj) {
    if (!obj.is_object()) return;
    if (auto it = obj.find("type");
        it == obj.end() || it->is_null() || (it->is_string() && it->get_ref<const std::string&>().empty())) {
        obj["type"] = "message";
    }
    if (auto it = obj.find("updated_at");
        it == obj.end() || it->is_null() || (it->is_string() && it->get_ref<const std::string&>().empty())) {
        if (auto createdIt = obj.find("created_at"); createdIt != obj.end() && createdIt->is_string()) {
            obj["updated_at"] = *createdIt;
        }
    }
}

// Normalizes FakeRows {"items":[...],"next_cursor":"..."} envelopes into the canonical
// protocol ListOutput shape ({<itemsKey>:[...], <cursorKey>:"..."}) and validates that
// every entry in the items array is a JSON object.
Result<Json> normalizeListEnvelope(Json obj, const char* itemsKey, const char* cursorKey, std::string_view label) {
    if (!obj.contains(itemsKey)) {
        if (auto it = obj.find("items"); it != obj.end()) {
            obj[itemsKey] = std::move(*it);
            obj.erase(it);
        } else {
            return Error{Errc::Corrupt, std::string(label) + " page is missing '" + itemsKey + "' array", {}};
        }
    }
    if (!obj[itemsKey].is_array()) {
        return Error{Errc::Corrupt, std::string(label) + " page '" + itemsKey + "' is not an array", {}};
    }
    for (const auto& entry : obj[itemsKey]) {
        if (!entry.is_object()) {
            return Error{Errc::Corrupt, std::string(label) + " page entry is not a JSON object", {}};
        }
    }
    if (!obj.contains(cursorKey) || obj[cursorKey].is_null()) {
        auto promoteCursor = [&](const char* alias) {
            if (auto it = obj.find(alias); it != obj.end() && it->is_string()) {
                obj[cursorKey] = *it;
                obj.erase(it);
                return true;
            }
            return false;
        };
        if (!promoteCursor("next_cursor")) {
            (void)promoteCursor("nextCursor");
        }
    }
    return obj;
}

template<class T, class FromJsonFn>
Result<T> decodeObjectRow(std::string_view json, std::string_view label, FromJsonFn&& fromJson) {
    auto parsed = parseJsonObject(json, label);
    if (!parsed) return parsed.error();
    try {
        return fromJson(parsed.value());
    } catch (const std::exception& error) {
        return Error{Errc::Corrupt, std::string(label) + " decode failed: " + error.what(), {}};
    }
}

template<class T, class FromJsonFn>
Result<T> decodeObjectPage(std::string_view json, const char* itemsKey, const char* cursorKey, std::string_view label,
                           FromJsonFn&& fromJson) {
    auto parsed = parseJsonObject(json, label);
    if (!parsed) return parsed.error();
    auto normalized = normalizeListEnvelope(std::move(parsed).value(), itemsKey, cursorKey, label);
    if (!normalized) return normalized.error();
    try {
        return fromJson(normalized.value());
    } catch (const std::exception& error) {
        return Error{Errc::Corrupt, std::string(label) + " page decode failed: " + error.what(), {}};
    }
}

} // namespace

Result<Asset> decodeAsset(std::string_view json) {
    return decodeObjectRow<Asset>(json, "asset", protocol::assets::fromJson_AssetResponse);
}
Result<Asset> decodeAsset(std::span<const std::byte> json) { return decodeAsset(viewAsString(json)); }
Result<Asset> decodeAsset(const Bytes& bytes) { return decodeAsset(bytes.view()); }

Result<AssetPage> decodeAssetPage(std::string_view json) {
    return decodeObjectPage<AssetPage>(json, "assets", "next", "asset", protocol::assets::fromJson_ListOutput);
}
Result<AssetPage> decodeAssetPage(std::span<const std::byte> json) { return decodeAssetPage(viewAsString(json)); }
Result<AssetPage> decodeAssetPage(const Bytes& bytes) { return decodeAssetPage(bytes.view()); }
Result<AssetPage> decodeAssetPage(const RowPage& page) {
    auto decoded = decodeAssetPage(page.body);
    if (decoded && !decoded.value().next.has_value() && !page.nextCursor.empty()) {
        decoded.value().next = page.nextCursor;
    }
    return decoded;
}

Result<Project> decodeProject(std::string_view json) {
    auto parsed = parseJsonObject(json, "project");
    if (!parsed) return parsed.error();
    normalizeProjectObject(parsed.value());
    try {
        return protocol::projects::fromJson_ProjectResponse(parsed.value());
    } catch (const std::exception& error) {
        return Error{Errc::Corrupt, std::string("project decode failed: ") + error.what(), {}};
    }
}
Result<Project> decodeProject(std::span<const std::byte> json) { return decodeProject(viewAsString(json)); }
Result<Project> decodeProject(const Bytes& bytes) { return decodeProject(bytes.view()); }

Result<ProjectPage> decodeProjectPage(std::string_view json) {
    auto parsed = parseJsonValue(json, "project page");
    if (!parsed) return parsed.error();

    ProjectPage out;
    Json* items = nullptr;
    if (parsed.value().is_array()) {
        items = &parsed.value();
    } else if (parsed.value().is_object()) {
        auto& obj = parsed.value();
        if (auto it = obj.find("projects"); it != obj.end() && it->is_array()) {
            items = &(*it);
        } else if (auto itemsIt = obj.find("items"); itemsIt != obj.end() && itemsIt->is_array()) {
            items = &(*itemsIt);
        } else {
            return Error{Errc::Corrupt, "project page object is missing 'projects' or 'items' array", {}};
        }
        for (const char* key : {"next", "next_cursor", "nextCursor"}) {
            if (auto it = obj.find(key); it != obj.end() && it->is_string()) {
                out.next = it->get<std::string>();
                break;
            }
        }
    } else {
        return Error{Errc::Corrupt, "project page payload is not a JSON array or object", {}};
    }

    out.projects.reserve(items->size());
    try {
        for (auto& entry : *items) {
            if (!entry.is_object()) {
                return Error{Errc::Corrupt, "project page entry is not a JSON object", {}};
            }
            normalizeProjectObject(entry);
            out.projects.push_back(protocol::projects::fromJson_ProjectResponse(entry));
        }
    } catch (const std::exception& error) {
        return Error{Errc::Corrupt, std::string("project page decode failed: ") + error.what(), {}};
    }
    return out;
}
Result<ProjectPage> decodeProjectPage(std::span<const std::byte> json) { return decodeProjectPage(viewAsString(json)); }
Result<ProjectPage> decodeProjectPage(const Bytes& bytes) { return decodeProjectPage(bytes.view()); }
Result<ProjectPage> decodeProjectPage(const RowPage& page) {
    auto decoded = decodeProjectPage(page.body);
    if (decoded && !decoded.value().next.has_value() && !page.nextCursor.empty()) {
        decoded.value().next = page.nextCursor;
    }
    return decoded;
}

Result<Job> decodeJob(std::string_view json) {
    return decodeObjectRow<Job>(json, "job", protocol::jobs::fromJson_JobResponse);
}
Result<Job> decodeJob(std::span<const std::byte> json) { return decodeJob(viewAsString(json)); }
Result<Job> decodeJob(const Bytes& bytes) { return decodeJob(bytes.view()); }

Result<JobPage> decodeJobPage(std::string_view json) {
    return decodeObjectPage<JobPage>(json, "jobs", "next_start_key", "job", protocol::jobs::fromJson_ListOutput);
}
Result<JobPage> decodeJobPage(std::span<const std::byte> json) { return decodeJobPage(viewAsString(json)); }
Result<JobPage> decodeJobPage(const Bytes& bytes) { return decodeJobPage(bytes.view()); }
Result<JobPage> decodeJobPage(const RowPage& page) {
    auto decoded = decodeJobPage(page.body);
    if (decoded && !decoded.value().next_start_key.has_value() && !page.nextCursor.empty()) {
        decoded.value().next_start_key = page.nextCursor;
    }
    return decoded;
}

Result<Thread> decodeThread(std::string_view json) {
    return decodeObjectRow<Thread>(json, "thread", protocol::threads::fromJson_ThreadResponse);
}
Result<Thread> decodeThread(std::span<const std::byte> json) { return decodeThread(viewAsString(json)); }
Result<Thread> decodeThread(const Bytes& bytes) { return decodeThread(bytes.view()); }

Result<ThreadPage> decodeThreadPage(std::string_view json) {
    return decodeObjectPage<ThreadPage>(json, "threads", "next", "thread", protocol::threads::fromJson_ListOutput);
}
Result<ThreadPage> decodeThreadPage(std::span<const std::byte> json) { return decodeThreadPage(viewAsString(json)); }
Result<ThreadPage> decodeThreadPage(const Bytes& bytes) { return decodeThreadPage(bytes.view()); }
Result<ThreadPage> decodeThreadPage(const RowPage& page) {
    auto decoded = decodeThreadPage(page.body);
    if (decoded && !decoded.value().next.has_value() && !page.nextCursor.empty()) {
        decoded.value().next = page.nextCursor;
    }
    return decoded;
}

Result<Message> decodeMessage(std::string_view json) {
    auto parsed = parseJsonObject(json, "message");
    if (!parsed) return parsed.error();
    normalizeMessageObject(parsed.value());
    try {
        return protocol::messages::fromJson_MessageResponse(parsed.value());
    } catch (const std::exception& error) {
        return Error{Errc::Corrupt, std::string("message decode failed: ") + error.what(), {}};
    }
}
Result<Message> decodeMessage(std::span<const std::byte> json) { return decodeMessage(viewAsString(json)); }
Result<Message> decodeMessage(const Bytes& bytes) { return decodeMessage(bytes.view()); }

Result<MessagePage> decodeMessagePage(std::string_view json) {
    auto parsed = parseJsonObject(json, "message");
    if (!parsed) return parsed.error();
    auto normalized = normalizeListEnvelope(std::move(parsed).value(), "messages", "next", "message");
    if (!normalized) return normalized.error();
    for (auto& entry : normalized.value()["messages"]) {
        normalizeMessageObject(entry);
    }
    try {
        return protocol::messages::fromJson_ListOutput(normalized.value());
    } catch (const std::exception& error) {
        return Error{Errc::Corrupt, std::string("message page decode failed: ") + error.what(), {}};
    }
}
Result<MessagePage> decodeMessagePage(std::span<const std::byte> json) { return decodeMessagePage(viewAsString(json)); }
Result<MessagePage> decodeMessagePage(const Bytes& bytes) { return decodeMessagePage(bytes.view()); }
Result<MessagePage> decodeMessagePage(const RowPage& page) {
    auto decoded = decodeMessagePage(page.body);
    if (decoded && !decoded.value().next.has_value() && !page.nextCursor.empty()) {
        decoded.value().next = page.nextCursor;
    }
    return decoded;
}

Result<Workflow> decodeWorkflow(std::string_view json) {
    return decodeObjectRow<Workflow>(json, "workflow", protocol::workflows::fromJson_WorkflowResponse);
}
Result<Workflow> decodeWorkflow(std::span<const std::byte> json) { return decodeWorkflow(viewAsString(json)); }
Result<Workflow> decodeWorkflow(const Bytes& bytes) { return decodeWorkflow(bytes.view()); }

Result<WorkflowPage> decodeWorkflowPage(std::string_view json) {
    return decodeObjectPage<WorkflowPage>(json, "workflows", "next", "workflow",
                                          protocol::workflows::fromJson_ListOutput);
}
Result<WorkflowPage> decodeWorkflowPage(std::span<const std::byte> json) {
    return decodeWorkflowPage(viewAsString(json));
}
Result<WorkflowPage> decodeWorkflowPage(const Bytes& bytes) { return decodeWorkflowPage(bytes.view()); }
Result<WorkflowPage> decodeWorkflowPage(const RowPage& page) {
    auto decoded = decodeWorkflowPage(page.body);
    if (decoded && !decoded.value().next.has_value() && !page.nextCursor.empty()) {
        decoded.value().next = page.nextCursor;
    }
    return decoded;
}

} // namespace nodetool::rows
