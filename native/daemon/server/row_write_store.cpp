#include "row_write_store.h"

#include "examples_store.h"
#include "lifecycle_store.h"
#include "row_generic.h"
#include "row_write_internal.h"

#include "nodetool/daemon/transport.h"
#include "nodetool/daemon/wire/paths.h"

#include <nodetool/protocol/generated/workflows_validators.h>

#include <algorithm>
#include <array>
#include <cstdint>
#include <string>
#include <utility>

namespace nodetool::daemon::server {
namespace rowwrites {
namespace detail {

namespace {
using store::Refusal;
using store::Statement;
using wire::ErrorCode;
} // namespace

Refusal invalidInput(std::string_view procedure) {
    return store::refuse(ErrorCode::Validation, "The input of " + std::string(procedure) + " is invalid");
}

void requireScope(const Call& call, const std::string& projectId, std::string_view what) {
    if (call.scope.covers(call.userId, projectId)) return;
    throw store::refuse(ErrorCode::GrantDenied, std::string(what) + " is in a project outside the granted scope");
}

void guardProject(sqlite3* db, const std::string& userId, const std::string& projectId) {
    if (projectId == "default") return;
    Statement query(db, "SELECT deleted_at FROM projects WHERE id = ? AND user_id = ?");
    if (!query.text(projectId).text(userId).row()) {
        store::requireOk(db, query, "the read of the project");
        throw store::refuse(ErrorCode::Internal, "Project not found");
    }
    if (savesql::optionalText(query.all(), "deleted_at")) throw store::refuse(ErrorCode::Internal, "Project has been deleted");
}

void execute(sqlite3* db, const std::string& sql, std::initializer_list<std::string> values) {
    Statement statement(db, sql);
    for (const auto& value : values) statement.text(value);
    if (!statement.done()) throw store::refuse(ErrorCode::Internal, std::string("a statement of the write failed: ") + sqlite3_errmsg(db));
}

void insert(sqlite3* db, std::string_view table, const Columns& columns) {
    std::string names;
    std::string marks;
    for (const auto& [name, value] : columns) {
        names += (names.empty() ? "" : ", ") + name;
        marks += marks.empty() ? "?" : ", ?";
    }
    Statement statement(db, "INSERT INTO " + std::string(table) + " (" + names + ") VALUES (" + marks + ")");
    for (const auto& [name, value] : columns) statement.cell(value);
    if (!statement.done()) {
        throw store::refuse(ErrorCode::Internal, "the " + std::string(table) + " row was not inserted: " + sqlite3_errmsg(db));
    }
}

bool isFullId(std::string_view id) noexcept {
    return id.size() == 32 && std::all_of(id.begin(), id.end(), [](char c) { return (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'); });
}

bool isString(const Ordered& object, const char* key, bool required, bool nullable, std::size_t min, std::size_t max) {
    const auto it = object.find(key);
    if (it == object.end()) return !required;
    if (it->is_null()) return nullable;
    if (!it->is_string()) return false;
    // Zod counts UTF-16 units. Every limit of these schemas is 1 or holds for the byte count of plain names.
    const auto size = it->get_ref<const std::string&>().size();
    return size >= min && size <= max;
}

bool isStringArray(const Ordered& object, const char* key, bool nullable) {
    const auto it = object.find(key);
    if (it == object.end()) return true;
    if (it->is_null()) return nullable;
    return it->is_array() && std::all_of(it->begin(), it->end(), [](const Ordered& item) { return item.is_string(); });
}

bool isObjectOrAbsent(const Ordered& object, const char* key, bool nullable) {
    const auto it = object.find(key);
    if (it == object.end()) return true;
    return it->is_null() ? nullable : it->is_object();
}

std::optional<std::string> member(const Ordered& object, const char* key) {
    const auto it = object.find(key);
    if (it == object.end() || !it->is_string()) return std::nullopt;
    return it->get<std::string>();
}

std::string text(const Ordered& object, const char* key, std::string_view procedure) {
    auto value = member(object, key);
    if (!value) throw invalidInput(procedure);
    return std::move(*value);
}

Cell textOrNull(const Ordered& object, const char* key) {
    auto value = member(object, key);
    return value ? Cell(std::move(*value)) : Cell(nullptr);
}

std::optional<Row> owned(sqlite3* db, const std::string& table, const std::string& userId, const std::string& id) {
    auto found = store::findOwned(db, table, userId, id);
    if (found.refusal) throw Refusal(std::move(found.refusal->error));
    return std::move(found.row);
}

std::string measured(const Call& call, const Json& answer, std::uint64_t reserve) {
    std::string text = answer.dump();
    if (text.size() + reserve > call.maxReplyBytes) {
        throw store::refuse(ErrorCode::TooLarge, "the answer is above the payload limit, so nothing was written", {{"limit", call.maxReplyBytes}});
    }
    return text;
}

RowWriteOutcome answered(std::string payload) {
    RowWriteOutcome outcome;
    outcome.payload = std::move(payload);
    return outcome;
}

} // namespace detail

namespace {

using detail::Call;
using detail::Cell;
using detail::Columns;
using detail::Ordered;
using detail::member;
using store::Json;
using store::Refusal;
using store::Row;
using store::Statement;
using wire::ErrorCode;

std::string text(const Row& row, std::string_view column) { return savesql::textOf(row, column); }

// JSON.stringify of a member, or NULL when it is absent or null.
Cell jsonOrNull(const Ordered& object, const char* key) {
    const auto it = object.find(key);
    return it == object.end() || it->is_null() ? Cell(nullptr) : Cell(savejson::stringify(*it));
}

Json orNull(const Ordered& object, const char* key) {
    const auto it = object.find(key);
    return it == object.end() ? Json(nullptr) : Json::parse(it->dump());
}

struct Transaction {
    explicit Transaction(sqlite3* db) : inner(db) {
        if (!inner.open()) throw store::refuse(ErrorCode::Busy, "the database is busy");
    }
    void commit() {
        if (!inner.commit()) throw store::refuse(ErrorCode::Internal, "the write did not commit");
    }
    savesql::Transaction inner;
};

// ---- threads -----------------------------------------------------------------

// toThreadResponse of document-services on the stored row: a write answers the project as stored.
Json threadOf(const Row& row) {
    const auto workflow = savesql::optionalText(row, "workflow_id");
    const Json columns = {{"id", text(row, "id")},
                          {"user_id", text(row, "user_id")},
                          {"workflow_id", workflow ? Json(*workflow) : Json(nullptr)},
                          {"project_id", text(row, "project_id")},
                          {"title", text(row, "title")},
                          {"kind", savesql::optionalText(row, "kind").value_or("chat")},
                          {"created_at", text(row, "created_at")},
                          {"updated_at", text(row, "updated_at")}};
    Json out = columns;
    out["etag"] = wire::sha256Hex(columns.dump()).substr(0, 32);
    return out;
}

Row threadRow(sqlite3* db, const std::string& id) {
    Statement query(db, "SELECT * FROM nodetool_threads WHERE id = ?");
    if (!query.text(id).row()) throw store::refuse(ErrorCode::Internal, "the thread row was not read");
    return query.all();
}

// Thread.create of the models: the row, after the save guard.
Row insertThread(const Call& call, const std::string& id, const std::string& projectId, const Cell& workflowId, const std::string& title,
                 const std::string& kind) {
    detail::guardProject(call.db, call.userId, projectId);
    const std::string now = store::nowIso();
    detail::insert(call.db, "nodetool_threads",
                   {{"id", id}, {"user_id", call.userId}, {"project_id", projectId}, {"workflow_id", workflowId}, {"title", title},
                    {"kind", kind}, {"created_at", now}, {"updated_at", now}});
    return threadRow(call.db, id);
}

// ownedThread of the chat module.
Row ownedThread(const Call& call, const std::string& id) {
    auto row = detail::owned(call.db, "nodetool_threads", call.userId, id);
    if (!row) throw store::refuse(ErrorCode::NotFound, "Thread not found");
    detail::requireScope(call, text(*row, "project_id"), "the thread");
    return std::move(*row);
}

RowWriteOutcome threadCreate(const Call& call) {
    const Ordered& input = call.input;
    const auto kind = member(input, "kind");
    if (!detail::isString(input, "title") || !detail::isString(input, "workflow_id", false, true) || !detail::isString(input, "project_id") ||
        !detail::isString(input, "kind") || (kind && *kind != "chat" && *kind != "create")) {
        throw detail::invalidInput("chat.threads.create");
    }
    const std::string projectId = member(input, "project_id").value_or("default");
    detail::requireScope(call, projectId, "the new thread");
    Transaction transaction(call.db);
    if (projectId == "personal:" + call.userId) {
        (void)lifecycle::ensurePersonal(call.db, call.userId);
    } else if (projectId != "default") {
        const auto project = detail::owned(call.db, "projects", call.userId, projectId);
        if (!project || savesql::optionalText(*project, "deleted_at")) throw store::refuse(ErrorCode::NotFound, "Project not found");
    }
    const Row row = insertThread(call, transport::randomHex32(), projectId, detail::textOrNull(input, "workflow_id"),
                                 member(input, "title").value_or(""), kind.value_or("chat"));
    std::string reply = detail::measured(call, threadOf(row));
    transaction.commit();
    return detail::answered(std::move(reply));
}

RowWriteOutcome threadUpdate(const Call& call) {
    if (!detail::isString(call.input, "id", true, false, 1) || !detail::isString(call.input, "title", true, false, 1)) {
        throw detail::invalidInput("chat.threads.update");
    }
    const Row stored = ownedThread(call, detail::text(call.input, "id", "chat.threads.update"));
    const std::string id = text(stored, "id");
    Transaction transaction(call.db);
    detail::guardProject(call.db, call.userId, text(stored, "project_id"));
    detail::execute(call.db, "UPDATE nodetool_threads SET title = ?, updated_at = ? WHERE id = ? AND user_id = ?",
                    {detail::text(call.input, "title", "chat.threads.update"), store::nextIsoAfter(text(stored, "updated_at")), id, call.userId});
    std::string reply = detail::measured(call, threadOf(threadRow(call.db, id)));
    transaction.commit();
    return detail::answered(std::move(reply));
}

RowWriteOutcome threadRemove(const Call& call) {
    if (!detail::isString(call.input, "id", true, false, 1)) throw detail::invalidInput("chat.threads.delete");
    const Row stored = ownedThread(call, detail::text(call.input, "id", "chat.threads.delete"));
    const std::string id = text(stored, "id");
    Transaction transaction(call.db);
    // The messages and the memories of the thread go with it.
    detail::execute(call.db, "DELETE FROM nodetool_messages WHERE thread_id = ?", {id});
    detail::execute(call.db, "DELETE FROM nodetool_memories WHERE user_id = ? AND thread_id = ?", {call.userId, id});
    lifecycle::eraseRunTraces(call.db, "thread", id);
    detail::execute(call.db, "DELETE FROM nodetool_threads WHERE id = ? AND user_id = ?", {id, call.userId});
    std::string reply = detail::measured(call, {{"ok", true}, {"id", id}, {"project_id", store::answeredProject(call.userId, text(stored, "project_id"))}});
    transaction.commit();
    return detail::answered(std::move(reply));
}

// ---- messages ----------------------------------------------------------------

// ensureThread of the chat module: the thread a client named before its first message.
Row ensureThread(const Call& call, const std::string& id, const Cell& workflowId) {
    if (auto existing = detail::owned(call.db, "nodetool_threads", call.userId, id)) {
        detail::requireScope(call, text(*existing, "project_id"), "the thread");
        return std::move(*existing);
    }
    Statement taken(call.db, "SELECT 1 FROM nodetool_threads WHERE id = ?");
    // An id that is not a full id, or that another user has, names no thread of the caller.
    if (!detail::isFullId(id) || taken.text(id).row()) throw store::refuse(ErrorCode::NotFound, "Thread not found");
    detail::requireScope(call, "default", "the new thread");
    return insertThread(call, id, "default", workflowId, "", "chat");
}

RowWriteOutcome messageCreate(const Call& call) {
    const Ordered& input = call.input;
    const auto content = input.find("content");
    const auto calls = input.find("tool_calls");
    const auto ensure = input.find("ensure_thread");
    const bool valid = detail::isString(input, "thread_id") && detail::isString(input, "workflow_id", false, true) &&
                       detail::isString(input, "role", true, false, 1) && detail::isString(input, "name", false, true) &&
                       content != input.end() && (content->is_string() || content->is_array() || content->is_object() || content->is_null()) &&
                       detail::isString(input, "tool_call_id", false, true) &&
                       (calls == input.end() || calls->is_null() || calls->is_array()) && detail::isString(input, "id") &&
                       (ensure == input.end() || ensure->is_boolean()) && detail::isString(input, "provider", false, true) &&
                       detail::isString(input, "model", false, true);
    if (!valid) throw detail::invalidInput("chat.messages.create");

    const std::string role = detail::text(input, "role", "chat.messages.create");
    const Cell workflowId = detail::textOrNull(input, "workflow_id");
    const std::string threadId = member(input, "thread_id").value_or("");
    Transaction transaction(call.db);
    Row thread;
    if (!threadId.empty()) {
        thread = ensure != input.end() && ensure->get<bool>() ? ensureThread(call, threadId, workflowId) : ownedThread(call, threadId);
    } else {
        // No thread: the message starts one in the loose bucket.
        detail::requireScope(call, "default", "the new thread");
        thread = insertThread(call, transport::randomHex32(), "default", workflowId, "New Thread", "chat");
    }
    // A client keeps the id it made unless a message of any user has it.
    std::string id = member(input, "id").value_or("");
    bool keep = detail::isFullId(id);
    if (keep) {
        Statement taken(call.db, "SELECT 1 FROM nodetool_messages WHERE id = ?");
        keep = !taken.text(id).row();
    }
    if (!keep) id = transport::randomHex32();
    // After the last message of the thread: a list orders by created_at, then
    // by the random id, so two messages in one millisecond would swap.
    std::string last;
    {
        Statement latest(call.db, "SELECT MAX(created_at) FROM nodetool_messages WHERE thread_id = ?");
        latest.text(text(thread, "id"));
        if (latest.row()) {
            const Cell cell = latest.column(0);
            if (const auto* value = std::get_if<std::string>(&cell)) last = *value;
        }
    }
    const std::string now = last.empty() ? store::nowIso() : store::nextIsoAfter(last);
    detail::insert(call.db, "nodetool_messages",
                   {{"id", id}, {"user_id", call.userId}, {"thread_id", text(thread, "id")}, {"role", role},
                    {"name", detail::textOrNull(input, "name")}, {"content", jsonOrNull(input, "content")},
                    {"tool_calls", jsonOrNull(input, "tool_calls")}, {"tool_call_id", detail::textOrNull(input, "tool_call_id")},
                    {"workflow_id", workflowId}, {"provider", detail::textOrNull(input, "provider")},
                    {"model", detail::textOrNull(input, "model")}, {"created_at", now}});
    // toMessageRow of the chat module, with the project a read answers.
    std::string reply = detail::measured(call, {{"type", "message"},
                                                 {"id", id},
                                                 {"user_id", call.userId},
                                                 {"thread_id", text(thread, "id")},
                                                 {"role", role},
                                                 {"name", orNull(input, "name")},
                                                 {"content", orNull(input, "content")},
                                                 {"tool_calls", orNull(input, "tool_calls")},
                                                 {"tool_call_id", orNull(input, "tool_call_id")},
                                                 {"provider", orNull(input, "provider")},
                                                 {"model", orNull(input, "model")},
                                                 {"cost", nullptr},
                                                 {"workflow_id", orNull(input, "workflow_id")},
                                                 {"agent_execution_id", nullptr},
                                                 {"execution_event_type", nullptr},
                                                 {"workflow_target", nullptr},
                                                 {"media_generation", nullptr},
                                                 {"created_at", now},
                                                 {"updated_at", now},
                                                 {"project_id", store::answeredProject(call.userId, text(thread, "project_id"))}});
    transaction.commit();
    return detail::answered(std::move(reply));
}

// ---- workflows ---------------------------------------------------------------

// The workflow row as the Workflow model answers it.
Json workflowOf(sqlite3* db, const std::string& userId, const std::string& id) {
    Statement query(db, "SELECT * FROM nodetool_workflows WHERE id = ? AND user_id = ?");
    if (!query.text(id).text(userId).row()) throw store::refuse(ErrorCode::Internal, "the workflow row was not read");
    const Json row = store::rowJson(query.all(), {"tags", "graph", "settings", "app_doc"}, {"receive_clipboard"});
    Json out = Json::object();
    for (const char* key : {"id", "user_id", "name", "tool_name", "description", "tags", "thumbnail", "thumbnail_url", "graph", "settings",
                            "package_name", "path", "run_mode", "workspace_id", "project_id", "html_app", "app_doc", "receive_clipboard",
                            "access", "file_path", "file_hash", "file_error", "last_writer_instance", "schema_version", "created_at",
                            "updated_at"}) {
        out[key] = row.contains(key) ? row[key] : Json(nullptr);
    }
    return out;
}

// The bytes a workflow answer gains after the commit of its create. The
// project file write records file_path, a key whose stem has at most 100 code
// points, and file_hash, a SHA-256 hex digest. Before the commit both are null.
constexpr std::uint64_t kFileStateBytes = 2048;

RowWriteOutcome fromLifecycle(LifecycleOutcome done) {
    RowWriteOutcome outcome;
    outcome.error = std::move(done.error);
    outcome.fileFailure = std::move(done.fileFailure);
    return outcome;
}

RowWriteOutcome workflowCreate(const Call& call) {
    const Ordered& input = call.input;
    bool valid = detail::isString(input, "name", true, false, 1) && detail::isString(input, "project_id") &&
                 detail::isStringArray(input, "tags", true) && detail::isString(input, "access") &&
                 detail::isObjectOrAbsent(input, "graph", true) && detail::isObjectOrAbsent(input, "settings", true) &&
                 detail::isObjectOrAbsent(input, "app_doc", true) && detail::isString(input, "from_example_package") &&
                 detail::isString(input, "from_example_name");
    for (const char* key : {"tool_name", "package_name", "path", "description", "thumbnail", "thumbnail_url", "run_mode", "workspace_id", "html_app"}) {
        valid = valid && detail::isString(input, key, false, true);
    }
    const auto graph = input.find("graph");
    bool sent = graph != input.end() && graph->is_object();
    if (valid && sent) valid = protocol::workflows::validate_graph(Json::parse(graph->dump())).success;
    if (!valid) throw detail::invalidInput("rowsWrite.workflows.create");
    const std::string projectId = member(input, "project_id").value_or("default");
    detail::requireScope(call, projectId, "the new workflow");

    Ordered seededExample = Ordered::object();
    const auto fromName = member(input, "from_example_name");
    const auto fromPkg = member(input, "from_example_package");
    const bool graphEmpty = !sent || !graph->contains("nodes") || !graph->at("nodes").is_array() || graph->at("nodes").empty();
    if (fromName && !fromName->empty() && graphEmpty) {
        auto loaded = examples::loadExample(fromPkg.value_or(""), *fromName);
        if (!loaded) {
            throw store::refuse(ErrorCode::NotFound, loaded.error().message);
        }
        seededExample = Ordered::parse(loaded.value().dump());
        if (const auto exGraph = seededExample.find("graph"); exGraph != seededExample.end() && exGraph->is_object()) {
            if (!protocol::workflows::validate_graph(Json::parse(exGraph->dump())).success) {
                throw store::refuse(ErrorCode::Validation, "example workflow graph is invalid");
            }
            sent = true;
        }
    }
    if (!sent) throw store::refuse(ErrorCode::Validation, "graph is required and must have nodes and edges arrays");

    // The fields the server's workflow service passes to the lifecycle.
    Ordered body = Ordered::object();
    for (const char* key : {"name", "tool_name", "package_name", "path", "tags", "description", "thumbnail", "thumbnail_url"}) {
        if (input.contains(key)) {
            body[key] = input[key];
        } else if (seededExample.contains(key) && !seededExample[key].is_null()) {
            body[key] = seededExample[key];
        }
    }
    body["access"] = member(input, "access").value_or("private") == "public" ? "public" : "private";
    for (const char* key : {"graph", "settings", "run_mode", "workspace_id"}) {
        if (std::string_view(key) == "graph" && graphEmpty && seededExample.contains("graph")) {
            body["graph"] = seededExample["graph"];
        } else if (input.contains(key)) {
            body[key] = input[key];
        } else if (seededExample.contains(key) && !seededExample[key].is_null()) {
            body[key] = seededExample[key];
        }
    }
    body["project_id"] = projectId;
    for (const char* key : {"html_app", "app_doc", "scope"}) {
        if (input.contains(key)) {
            body[key] = input[key];
        } else if (seededExample.contains(key) && !seededExample[key].is_null()) {
            body[key] = seededExample[key];
        }
    }
    const std::string id = transport::randomHex32();
    body["id"] = id;
    // The answer is read after the commit. Its size is checked before it, with room for the file state.
    const lifecycle::BeforeCommit measure = [&call](sqlite3* db, const std::string& made) {
        (void)detail::measured(call, workflowOf(db, call.userId, made), kFileStateBytes);
    };
    RowWriteOutcome outcome = fromLifecycle(lifecycle::run(call.db, call.database, {true, call.userId, "workflow", body.dump()}, measure));
    if (!outcome.error) outcome.payload = workflowOf(call.db, call.userId, id).dump();
    return outcome;
}

RowWriteOutcome workflowRemove(const Call& call) {
    if (!detail::isString(call.input, "id", true, false, 1)) throw detail::invalidInput("rowsWrite.workflows.delete");
    const auto row = detail::owned(call.db, "nodetool_workflows", call.userId, detail::text(call.input, "id", "rowsWrite.workflows.delete"));
    if (!row) throw store::refuse(ErrorCode::NotFound, "Workflow not found");
    const std::string projectId = text(*row, "project_id");
    detail::requireScope(call, projectId, "the workflow");
    Ordered body = Ordered{{"id", text(*row, "id")}};
    if (call.input.contains("scope")) body["scope"] = call.input["scope"];
    std::string reply = detail::measured(call, {{"ok", true}, {"id", text(*row, "id")}, {"project_id", store::answeredProject(call.userId, projectId)}});
    RowWriteOutcome outcome = fromLifecycle(lifecycle::run(call.db, call.database, {false, call.userId, "workflow", body.dump()}));
    if (!outcome.error) outcome.payload = std::move(reply);
    return outcome;
}

struct Method {
    std::string_view method;
    // The module procedure of the Node server, which the refusal of a bad input names.
    std::string_view procedure;
    RowWriteOutcome (*run)(const Call&);
};

constexpr std::array<Method, 12> kMethods{{
    {"threads.create", "chat.threads.create", threadCreate},
    {"threads.update", "chat.threads.update", threadUpdate},
    {"threads.remove", "chat.threads.delete", threadRemove},
    {"messages.create", "chat.messages.create", messageCreate},
    {"workflows.create", "rowsWrite.workflows.create", workflowCreate},
    {"workflows.remove", "rowsWrite.workflows.delete", workflowRemove},
    {"entities.upsert", "rowsWrite.entities.upsert", detail::entityUpsert},
    {"entities.update", "rowsWrite.entities.update", detail::entityUpdate},
    {"entities.remove", "rowsWrite.entities.delete", detail::entityRemove},
    {"projects.update", "projects.update", detail::projectUpdate},
    {"projects.remove", "projects.remove", detail::projectRemove},
    {kEnsurePersonal, "Project.ensurePersonal", detail::projectEnsurePersonal},
}};

const Method* find(std::string_view method) noexcept {
    for (const auto& entry : kMethods) {
        if (entry.method == method) return &entry;
    }
    return nullptr;
}

} // namespace

bool serves(std::string_view method) noexcept { return find(method) != nullptr; }

RowWriteOutcome run(sqlite3* db, const std::filesystem::path& database, const RowWriteRequest& request) {
    // rows.put, rows.patch and rows.batch run on this connection too (gap C14).
    if (rowgeneric::serves(request.method)) return rowgeneric::write(db, request.userId, request.method, request.input, request.maxReplyBytes);
    try {
        const Method* method = find(request.method);
        if (method == nullptr) throw store::refuse(ErrorCode::Unsupported, request.method + " is not a row write");
        const Ordered input = request.input.empty() ? Ordered::object() : Ordered::parse(request.input, nullptr, false);
        if (!input.is_object()) throw detail::invalidInput(method->procedure);
        const store::Scope scope = store::Scope::of(Json::parse(input.dump()));
        // A scope that is not a list of project ids fails the schema of the input.
        if (!scope.valid) throw detail::invalidInput(method->procedure);
        return method->run(Call{db, database, request.userId, input, scope, request.maxReplyBytes});
    } catch (Refusal& refusal) {
        RowWriteOutcome outcome;
        outcome.error = std::move(refusal.error);
        return outcome;
    } catch (const nlohmann::json::exception& error) {
        RowWriteOutcome outcome;
        outcome.error = wire::WireError::make(ErrorCode::Internal, std::string("the write failed: ") + error.what());
        return outcome;
    } catch (const std::filesystem::filesystem_error& error) {
        RowWriteOutcome outcome;
        outcome.error = wire::WireError::make(ErrorCode::Internal, std::string("the write failed: ") + error.what());
        return outcome;
    }
}

} // namespace rowwrites

Result<std::unique_ptr<RowWriteStore>> RowWriteStore::open(const std::filesystem::path& database) {
    std::string error;
    store::Db db = store::openDb(database, false, &error);
    if (!db) return Error{Errc::Internal, "the row write store cannot open the database: " + error, {}};
    (void)sqlite3_busy_timeout(db.get(), 30000);
    (void)savesql::exec(db.get(), "PRAGMA journal_mode = WAL");
    (void)savesql::exec(db.get(), "PRAGMA synchronous = NORMAL");
    return std::make_unique<RowWriteStore>(database, std::make_unique<store::Worker>(std::move(db)));
}

RowWriteStore::RowWriteStore(std::filesystem::path database, std::unique_ptr<store::Worker> worker)
    : m_database(std::move(database)), m_worker(std::move(worker)) {}

void RowWriteStore::submit(RowWriteRequest request, std::function<void(RowWriteOutcome)> done) {
    // The closure holds values only: the worker gives it the write connection.
    m_worker->post([database = m_database, request = std::move(request), done = std::move(done)](sqlite3* db) {
        done(rowwrites::run(db, database, request));
    });
}

ShutdownStatus RowWriteStore::shutdown(std::chrono::steady_clock::time_point deadline) { return m_worker->shutdown(deadline); }

} // namespace nodetool::daemon::server
