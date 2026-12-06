#include "rows_write.h"

#include <array>
#include <utility>

namespace nodetool::daemon::server {
namespace {

struct RowWriteMethod {
    std::string_view method;
    std::string_view procedure;
    // The scheduler key is `keyKind`, a colon and the body's `keyField`.
    std::string_view keyKind;
    std::string_view keyField;
    bool refreshRoots;
};

// The wire names follow 7.6 (`remove`), the lane names the server's routers (`delete`).
constexpr std::array<RowWriteMethod, 9> kMethods{{
    {"threads.create", "threads.create", "thread", "", false},
    {"threads.update", "threads.update", "thread", "id", false},
    {"threads.remove", "threads.delete", "thread", "id", false},
    {"messages.create", "messages.create", "thread", "thread_id", false},
    {"workflows.create", "workflows.create", "workflow", "id", true},
    {"workflows.remove", "workflows.delete", "workflow", "id", true},
    {"entities.upsert", "entities.upsert", "asset", "imageAssetId", true},
    {"entities.update", "entities.update", "asset", "id", true},
    {"entities.remove", "entities.delete", "asset", "id", false},
}};

const RowWriteMethod* find(std::string_view method) noexcept {
    for (const auto& entry : kMethods) {
        if (entry.method == method) return &entry;
    }
    return nullptr;
}

std::string field(const nlohmann::json& object, std::string_view key) {
    if (!object.is_object()) return {};
    const auto it = object.find(key);
    return it != object.end() && it->is_string() ? it->get<std::string>() : std::string();
}

wire::ChangeEvent eventOf(std::string kind, wire::Change change, const nlohmann::json& row, std::string id,
                          const std::string& writerInstance, const std::string& ownerId) {
    wire::ChangeEvent event;
    event.kind = std::move(kind);
    event.id = id.empty() ? field(row, "id") : std::move(id);
    // Every row write answers the project of its row. A loose row is in its
    // owner's Personal project, as a read answers it (daemon.md 5.4), so a
    // session with a project scope gets the event.
    if (row.is_object()) {
        std::string project = field(row, "project_id");
        event.projectId = project.empty() || project == "default" ? "personal:" + ownerId : std::move(project);
    }
    event.change = change;
    if (change != wire::Change::Deleted) {
        if (std::string updatedAt = field(row, "updated_at"); !updatedAt.empty()) {
            event.revision = wire::Revision{std::move(updatedAt), std::nullopt};
        }
    }
    event.writerInstance = writerInstance;
    event.ownerId = ownerId;
    return event;
}

} // namespace

bool isRowWriteMethod(std::string_view method) noexcept { return find(method) != nullptr; }

std::string_view rowWriteProcedure(std::string_view method) noexcept {
    const auto* entry = find(method);
    return entry ? entry->procedure : std::string_view{};
}

std::optional<RowWritePlan> planRowWrite(std::string_view method, const nlohmann::json& body) {
    const auto* entry = find(method);
    if (!entry) return std::nullopt;
    RowWritePlan plan;
    plan.procedure = std::string(entry->procedure);
    plan.refreshRoots = entry->refreshRoots;
    plan.key = std::string(entry->keyKind);
    if (!entry->keyField.empty() && body.is_object()) {
        const auto it = body.find(entry->keyField);
        if (it != body.end() && it->is_string() && !it->get_ref<const std::string&>().empty()) {
            plan.key += ":" + it->get<std::string>();
        }
    }
    return plan;
}

std::vector<wire::ChangeEvent> rowWriteEvents(std::string_view method, const nlohmann::json& body,
                                              const nlohmann::json& output, const std::string& writerInstance,
                                              const std::string& ownerId) {
    using wire::Change;
    const auto one = [&](std::string kind, Change change, const nlohmann::json& row, std::string id = {}) {
        return eventOf(std::move(kind), change, row, std::move(id), writerInstance, ownerId);
    };
    const std::string bodyId = field(body, "id");
    if (method == "threads.create") return {one("thread", Change::Created, output)};
    if (method == "threads.update") return {one("thread", Change::Updated, output)};
    // A delete answers {ok, id, project_id}: the full id and the project of the removed row.
    const std::string removedId = field(output, "id").empty() ? bodyId : field(output, "id");
    if (method == "threads.remove") return {one("thread", Change::Deleted, output, removedId)};
    if (method == "messages.create") return {one("message", Change::Created, output)};
    if (method == "workflows.create") return {one("workflow", Change::Created, output)};
    if (method == "workflows.remove") return {one("workflow", Change::Deleted, output, removedId)};
    if (method == "entities.upsert") {
        const nlohmann::json entity = output.is_object() && output.contains("entity") ? output["entity"] : nlohmann::json();
        const bool created = output.is_object() && output.value("created", false);
        return {one("entity", created ? Change::Created : Change::Updated, entity), one("asset", Change::Updated, entity)};
    }
    if (method == "entities.update") return {one("entity", Change::Updated, output), one("asset", Change::Updated, output)};
    if (method == "entities.remove") {
        // The removed row answers no updated_at, so the asset event has no revision.
        return {one("entity", Change::Deleted, output, removedId), one("asset", Change::Updated, output, removedId)};
    }
    return {};
}

} // namespace nodetool::daemon::server
