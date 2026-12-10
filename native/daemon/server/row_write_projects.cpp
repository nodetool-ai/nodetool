#include "row_write_internal.h"

#include "gap_files.h"
#include "lifecycle_store.h"

#include "nodetool/daemon/wire/paths.h"

#include <array>
#include <cstdio>
#include <ctime>
#include <fstream>
#include <optional>
#include <sstream>
#include <system_error>
#include <utility>

// projects.update and projects.remove (daemon.md 7.6). The rules are those of
// Project.updateOwned and Project.deleteOwned of the models and of
// deleteProjectForUser of project-services, for a local deployment with no
// restore period: the row becomes a tombstone, the rows of the project go, and
// the folder goes to the trash only when NodeTool made it. The daemon's own
// kEnsurePersonal write is Project.ensurePersonal of the models.
namespace nodetool::daemon::server::rowwrites::detail {
namespace {

namespace fs = std::filesystem;
using store::Statement;
using wire::ErrorCode;

std::string text(const Row& row, std::string_view column) { return savesql::textOf(row, column); }

wire::ChangeEvent eventOf(const std::string& id, wire::Change change, const std::string& updatedAt, const std::string& ownerId) {
    wire::ChangeEvent event;
    event.kind = "project";
    event.id = id;
    event.projectId = id;
    event.change = change;
    if (!updatedAt.empty()) event.revision = wire::Revision{updatedAt, std::nullopt};
    event.ownerId = ownerId;
    return event;
}

// changingAccess of the models: the access epoch of the project moves with the write.
void bumpEpoch(sqlite3* db, const std::string& id) {
    execute(db, "INSERT INTO access_epochs (id, kind, object_id, epoch) VALUES (?, 'project', ?, 1) "
                "ON CONFLICT(id) DO UPDATE SET epoch = epoch + 1", {"project:" + id, id});
}

bool tableExists(sqlite3* db, const std::string& table) {
    Statement query(db, "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?");
    return query.text(table).row();
}

// ---- the folder of a removed project -----------------------------------------

bool isDirectory(const fs::path& path) {
    std::error_code ec;
    return fs::is_directory(path, ec);
}

bool entryExists(const fs::path& path) {
    std::error_code ec;
    return fs::symlink_status(path, ec).type() != fs::file_type::not_found && !ec;
}

// The folder has the record that NodeTool made it for this project (isFolderMarkedCreated).
bool markedCreated(const fs::path& folder, const std::string& projectId) {
    std::ifstream in(folder / ".nodetool" / "created.json", std::ios::binary);
    if (!in) return false;
    std::ostringstream content;
    content << in.rdbuf();
    const Json mark = Json::parse(content.str(), nullptr, false);
    return mark.is_object() && store::stringOf(mark, "format") == "nodetool.folder-created" && store::stringOf(mark, "project_id") == projectId;
}

// The managed workspace folder of the user (getManagedWorkspaceDir of the config), which is never trashed.
fs::path managedRoot(const fs::path& database, const std::string& userId) {
    std::string segment;
    for (const char c : userId) {
        const bool safe = (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '.' || c == '_' || c == '-';
        segment += safe ? c : '_';
    }
    if (const auto dots = segment.find_first_not_of('.'); dots != 0 && !segment.empty()) {
        segment = "_" + (dots == std::string::npos ? std::string() : segment.substr(dots));
    }
    if (segment.empty()) segment = "default";
    const std::string configured = wire::envUtf8("NODETOOL_WORKSPACES_DIR");
    return (configured.empty() ? database.parent_path() / "workspaces" : wire::pathFromUtf8(configured)) / segment;
}

// The folder new projects go in: the PROJECTS_DIR setting of the user, else the environment, else ~/NodeTool.
fs::path projectsDir(sqlite3* db, const std::string& userId) {
    std::string configured;
    {
        Statement setting(db, "SELECT value FROM nodetool_settings WHERE user_id = ? AND key = 'PROJECTS_DIR'");
        if (setting.text(userId).row()) configured = text(setting.all(), "value");
    }
    if (configured.find_first_not_of(" \t\r\n") == std::string::npos) configured = wire::envUtf8("PROJECTS_DIR");
    if (configured.empty()) configured = "~/NodeTool";
    if (configured.starts_with("~")) configured = wire::pathUtf8(gapfiles::userHome()) + configured.substr(1);
    return wire::pathFromUtf8(configured);
}

// `folder` under the first free name in `directory`. Nullopt: no name was free, or the rename failed.
template <typename Names>
std::optional<fs::path> renameInto(const fs::path& folder, const fs::path& directory, Names names) {
    for (int attempt = 1; attempt <= 1000; ++attempt) {
        const fs::path target = directory / wire::pathFromUtf8(names(attempt));
        if (entryExists(target)) continue;
        std::error_code ec;
        fs::rename(folder, target, ec);
        return ec ? std::nullopt : std::optional<fs::path>(target);
    }
    return std::nullopt;
}

std::tm localNow() {
    const std::time_t now = std::time(nullptr);
    std::tm local{};
#ifdef _WIN32
    (void)localtime_s(&local, &now);
#else
    (void)localtime_r(&now, &local);
#endif
    return local;
}

std::string stamp(const char* format) {
    const std::tm local = localNow();
    std::array<char, 32> out{};
    const std::size_t size = std::strftime(out.data(), out.size(), format, &local);
    return std::string(out.data(), size);
}

#if !defined(__APPLE__) && !defined(_WIN32)
// encodeURIComponent of each segment of the path, as the trash record of the desktop names the folder.
std::string encodedPath(const std::string& path) {
    std::string out;
    for (const unsigned char c : path) {
        const bool plain = (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '/' ||
                           std::string_view("-_.!~*'()").find(static_cast<char>(c)) != std::string_view::npos;
        if (plain) {
            out += static_cast<char>(c);
        } else {
            std::array<char, 4> hex{};
            (void)std::snprintf(hex.data(), hex.size(), "%%%02X", c);
            out += hex.data();
        }
    }
    return out;
}
#endif

// moveToOsTrash of project-services. Nullopt: the system has no trash here, or the move failed.
std::optional<fs::path> moveToOsTrash(const fs::path& folder) {
    const std::string name = wire::pathUtf8(folder.filename());
    const auto numbered = [&](int attempt) { return attempt == 1 ? name : name + " " + std::to_string(attempt); };
#if defined(__APPLE__)
    const fs::path trash = gapfiles::userHome() / ".Trash";
    if (!entryExists(trash)) return std::nullopt;
    return renameInto(folder, trash, numbered);
#elif defined(_WIN32)
    (void)numbered;
    return std::nullopt;
#else
    // The trash of the freedesktop specification: the folder under files/, its record under info/.
    std::string dataHome = wire::envUtf8("XDG_DATA_HOME");
    const fs::path trash = (dataHome.find_first_not_of(" \t\r\n") == std::string::npos ? gapfiles::userHome() / ".local" / "share"
                                                                                        : wire::pathFromUtf8(dataHome)) / "Trash";
    std::error_code ec;
    fs::create_directories(trash / "files", ec);
    fs::create_directories(trash / "info", ec);
    const std::string record = "[Trash Info]\nPath=" + encodedPath(wire::pathUtf8(folder)) + "\nDeletionDate=" + stamp("%Y-%m-%dT%H:%M:%S") + "\n";
    for (int attempt = 1; attempt <= 1000; ++attempt) {
        const std::string candidate = numbered(attempt);
        const fs::path info = trash / "info" / wire::pathFromUtf8(candidate + ".trashinfo");
        const auto made = gapfiles::createExclusive(info);
        if (made == gapfiles::Created::Exists) continue;
        if (made == gapfiles::Created::Failed) return std::nullopt;
        const fs::path target = trash / "files" / wire::pathFromUtf8(candidate);
        if (entryExists(target)) {
            gapfiles::removeFile(info);
            continue;
        }
        if (!gapfiles::writeFileAtomic(info, record)) {
            gapfiles::removeFile(info);
            return std::nullopt;
        }
        fs::rename(folder, target, ec);
        if (ec) {
            gapfiles::removeFile(info);
            return std::nullopt;
        }
        return target;
    }
    return std::nullopt;
#endif
}

// disposeProjectFolder of project-services: what the delete did with the folder.
Json disposeFolder(const Call& call, const std::string& projectId, const std::optional<Row>& workspace) {
    const auto disposal = [](const char* action, const fs::path& path) {
        return Json{{"action", action}, {"path", path.empty() ? Json(nullptr) : Json(wire::pathUtf8(path))}};
    };
    if (!workspace || text(*workspace, "project_id") != projectId) return disposal("none", {});
    const fs::path folder = wire::pathFromUtf8(text(*workspace, "path"));
    // A row with no folder on this disk has nothing to move.
    if (!folder.is_absolute() || !isDirectory(folder)) return disposal("none", {});
    const bool made = text(*workspace, "origin") == "created" && savesql::integerOf(*workspace, "is_default") == 0 &&
                      folder != managedRoot(call.database, call.userId) && markedCreated(folder, projectId);
    if (!made) {
        // A folder the user brought stays. Only the folder NodeTool keeps in it goes.
        std::error_code ec;
        fs::remove_all(folder / ".nodetool", ec);
        return disposal("kept", folder);
    }
    if (const auto trashed = moveToOsTrash(folder)) return disposal("trashed", *trashed);
    // No system trash: the folder moves aside, under the folder of the projects.
    const fs::path aside = projectsDir(call.db, call.userId) / ".trash";
    std::error_code ec;
    fs::create_directories(aside, ec);
    const std::string name = wire::pathUtf8(folder.filename()) + "-" + stamp("%Y%m%d-%H%M%S");
    const auto moved = renameInto(folder, aside, [&](int attempt) { return attempt == 1 ? name : name + "-" + std::to_string(attempt); });
    return moved ? disposal("moved_aside", *moved) : disposal("trash_failed", folder);
}

// ---- the rows of a removed project -------------------------------------------

// A document table of a project, with the type its grants name and the tables of its versions and runs.
struct DocumentTable {
    const char* table = nullptr;
    const char* type = nullptr;
    std::array<std::pair<const char*, const char*>, 5> children{};  // table, column
};

constexpr std::array<DocumentTable, 6> kDocuments{{
    {"storyboards", "storyboard", {}},
    {"scripts", "script", {}},
    {"timeline_sequences", "timeline", {{{"timeline_sequence_versions", "timeline_id"}}}},
    {"image_documents", "sketch", {{{"image_document_versions", "image_document_id"}}}},
    {"applications", "application",
     {{{"app_instances", "application_id"}, {"application_versions", "application_id"}, {"application_invocations", "application_id"},
       {"application_budgets", "application_id"}, {"application_deployments", "application_id"}}}},
    {"js_scripts", "jsscript", {{{"js_script_versions", "js_script_id"}}}},
}};

// The complete ownership inventory of Project.deleteOwned: every table with a row of the project.
constexpr std::array<const char*, 28> kProjectTables{
    "storyboards", "scripts", "timeline_sequences", "image_documents", "applications", "js_scripts", "games", "nodetool_assets",
    "nodetool_workflows", "nodetool_threads", "nodetool_jobs", "nodetool_workspaces", "nodetool_predictions", "project_blobs",
    "project_workspace_hashes", "transfer_placements", "recovery_copies", "transferred_conversations", "revision_set_files",
    "revision_set_workspace_files", "revision_set_entries", "revision_sets", "cloud_receives", "cloud_sends", "cloud_link_files",
    "cloud_link_workspace_files", "cloud_link_documents", "cloud_links"};

// Project.deleteOwned of the models, inside the caller's transaction. The tombstone row stays.
void removeProjectRows(sqlite3* db, const std::string& userId, const std::string& id) {
    const std::string now = store::nowIso();
    // A run that still writes sees its job cancelled, and the tombstone refuses its late rows.
    execute(db, "UPDATE nodetool_jobs SET status = 'cancelled', finished_at = ?, updated_at = ? WHERE user_id = ? AND project_id = ? "
                "AND status NOT IN ('completed', 'failed', 'cancelled')", {now, now, userId, id});
    const std::string threads = "(SELECT id FROM nodetool_threads WHERE user_id = ?1 AND project_id = ?2)";
    execute(db, "DELETE FROM nodetool_messages WHERE thread_id IN " + threads, {userId, id});
    execute(db, "DELETE FROM nodetool_memories WHERE user_id = ?1 AND thread_id IN " + threads, {userId, id});

    // What the delete of one workflow or one document cascades (removeProjectDependents).
    const auto rowsOf = [](const char* table) { return std::string("(SELECT id FROM ") + table + " WHERE user_id = ?1 AND project_id = ?2)"; };
    const std::string workflows = rowsOf("nodetool_workflows");
    for (const char* table : {"trigger_registrations", "nodetool_workflow_versions", "nodetool_workflow_collaborators", "nodetool_workflow_shares"}) {
        execute(db, std::string("DELETE FROM ") + table + " WHERE workflow_id IN " + workflows, {userId, id});
    }
    const auto byDocument = [&](const char* table, const char* type, const std::string& rows) {
        execute(db, std::string("DELETE FROM ") + table + " WHERE document_type = ?3 AND document_id IN " + rows, {userId, id, type});
    };
    byDocument("nodetool_share_role_limits", "workflow", workflows);
    // Save results are never kept.
    const auto mutations = [&](const char* type, const std::string& rows) {
        execute(db, "DELETE FROM document_mutations WHERE kind = ?3 AND document_id IN " + rows, {userId, id, type});
    };
    mutations("workflow", workflows);
    // D1: no reference set outlives its document.
    const std::array<const char*, 3> refTables{"nodetool_document_refs", "nodetool_document_ref_sets", "nodetool_document_admitted_files"};
    for (const char* table : refTables) byDocument(table, "workflow", workflows);
    for (const auto& document : kDocuments) {
        if (!tableExists(db, document.table)) continue;
        const std::string rows = rowsOf(document.table);
        for (const auto& [table, column] : document.children) {
            if (table == nullptr) continue;
            execute(db, std::string("DELETE FROM ") + table + " WHERE " + column + " IN " + rows, {userId, id});
        }
        for (const char* table : {"nodetool_document_collaborators", "nodetool_document_shares", "nodetool_share_role_limits"}) {
            byDocument(table, document.type, rows);
        }
        for (const char* table : refTables) byDocument(table, document.type, rows);
        mutations(document.type, rows);
    }
    // The rows that only a foreign key ties to a row of the project. The Node server leaves them to the
    // cascade of the key. The daemon names them, so the delete does not depend on `PRAGMA foreign_keys`.
    execute(db, "DELETE FROM text_document_versions WHERE asset_id IN " + rowsOf("nodetool_assets"), {userId, id});
    for (const char* table : {"nodetool_generation_attachments", "nodetool_generation_outputs", "nodetool_generation_attempts"}) {
        if (!tableExists(db, table)) continue;
        execute(db, std::string("DELETE FROM ") + table + " WHERE generation_id IN " + rowsOf("nodetool_predictions"), {userId, id});
    }
    for (const char* table : kProjectTables) {
        // A database of an older schema lacks the newest tables.
        if (!tableExists(db, table)) continue;
        execute(db, std::string("DELETE FROM ") + table + " WHERE user_id = ? AND project_id = ?", {userId, id});
    }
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

} // namespace

RowWriteOutcome projectUpdate(const Call& call) {
    const Ordered& input = call.input;
    const auto patch = input.find("patch");
    if (!isString(input, "id", true) || patch == input.end() || !patch->is_object() || !isString(*patch, "name", false, false, 1, 200) ||
        !isString(*patch, "kind", false, false, 0, 64) || (!patch->contains("name") && !patch->contains("kind"))) {
        throw invalidInput("projects.update");
    }
    const auto stored = owned(call.db, "projects", call.userId, detail::text(input, "id", "projects.update"));
    if (!stored || savesql::optionalText(*stored, "deleted_at")) throw store::refuse(ErrorCode::NotFound, "Project not found");
    const std::string id = text(*stored, "id");
    requireScope(call, id, "the project");
    const auto name = member(*patch, "name");
    const auto kind = member(*patch, "kind");
    // Personal is a permanent space: its kind never changes, and no project takes it.
    if (kind && *kind != text(*stored, "kind") && (text(*stored, "kind") == "personal" || *kind == "personal")) {
        throw store::refuse(ErrorCode::NotFound, "Project not found");
    }
    const std::string updatedAt = store::nextIsoAfter(text(*stored, "updated_at"));
    Transaction transaction(call.db);
    execute(call.db, "UPDATE projects SET name = ?, kind = ?, updated_at = ? WHERE id = ? AND user_id = ?",
            {name.value_or(text(*stored, "name")), kind.value_or(text(*stored, "kind")), updatedAt, id, call.userId});
    Statement query(call.db, "SELECT * FROM projects WHERE id = ? AND user_id = ?");
    if (!query.text(id).text(call.userId).row()) throw store::refuse(ErrorCode::Internal, "the project row was not read");
    Json project = store::rowJson(query.all(), {});
    if (const auto wsId = project.find("workspace_id"); wsId != project.end() && wsId->is_string() && !wsId->get_ref<const std::string&>().empty()) {
        Statement ws(call.db, "SELECT path, origin FROM nodetool_workspaces WHERE id = ? AND user_id = ? LIMIT 1");
        if (ws.text(wsId->get<std::string>()).text(call.userId).row()) {
            const Row found = ws.all();
            const std::string path = text(found, "path");
            const std::string rawOrigin = text(found, "origin");
            const std::string origin = rawOrigin == "adopted" ? "adopted" : "created";
            std::error_code ec;
            const bool accessible = !path.empty() && std::filesystem::is_directory(wire::pathFromUtf8(path), ec);
            project["folder"] = Json{{"workspace_id", *wsId},
                                     {"path", path},
                                     {"origin", origin},
                                     {"is_accessible", accessible},
                                     {"on_delete", origin == "adopted" ? "keep" : "trash"}};
        }
    }
    std::string reply = measured(call, std::move(project));
    transaction.commit();
    RowWriteOutcome outcome = answered(std::move(reply));
    outcome.events.push_back(eventOf(id, wire::Change::Updated, updatedAt, call.userId));
    return outcome;
}

RowWriteOutcome projectRemove(const Call& call) {
    if (!isString(call.input, "id", true)) throw invalidInput("projects.remove");
    // A tombstone is still found, so a remove that failed after it can run again.
    const auto stored = owned(call.db, "projects", call.userId, detail::text(call.input, "id", "projects.remove"));
    if (!stored) throw store::refuse(ErrorCode::NotFound, "Project not found");
    if (text(*stored, "kind") == "personal") throw store::refuse(ErrorCode::Validation, "Personal cannot be deleted");
    const std::string id = text(*stored, "id");
    requireScope(call, id, "the project");
    if (!savesql::optionalText(*stored, "deleted_at")) {
        // The tombstone commits first: from here no run writes a row into the project.
        Transaction transaction(call.db);
        bumpEpoch(call.db, id);
        const std::string now = store::nowIso();
        execute(call.db, "UPDATE projects SET deleted_at = ?, archived_at = NULL, updated_at = ? WHERE id = ? AND user_id = ?",
                {now, now, id, call.userId});
        transaction.commit();
    }
    std::optional<Row> workspace;
    if (const auto workspaceId = savesql::optionalText(*stored, "workspace_id")) {
        Statement query(call.db, "SELECT * FROM nodetool_workspaces WHERE id = ? AND user_id = ?");
        if (query.text(*workspaceId).text(call.userId).row()) workspace = query.all();
    }
    const Json folder = disposeFolder(call, id, workspace);
    {
        Transaction transaction(call.db);
        bumpEpoch(call.db, id);
        removeProjectRows(call.db, call.userId, id);
        transaction.commit();
    }
    RowWriteOutcome outcome;
    outcome.result = Json{{"ok", true}, {"folder", folder}}.dump();
    outcome.events.push_back(eventOf(id, wire::Change::Deleted, {}, call.userId));
    return outcome;
}

RowWriteOutcome projectEnsurePersonal(const Call& call) {
    // The row Project.ensurePersonal resolves: the oldest personal project of the owner.
    const auto personal = [&]() -> std::optional<Row> {
        Statement query(call.db, "SELECT * FROM projects WHERE user_id = ? AND kind = 'personal' ORDER BY created_at LIMIT 1");
        if (query.text(call.userId).row()) return query.all();
        return std::nullopt;
    };
    Transaction transaction(call.db);
    if (personal()) return {};
    (void)lifecycle::ensurePersonal(call.db, call.userId);
    const auto made = personal();
    if (!made) throw store::refuse(ErrorCode::Internal, "Unable to resolve Personal project");
    transaction.commit();
    RowWriteOutcome outcome;
    outcome.events.push_back(eventOf(text(*made, "id"), wire::Change::Created, text(*made, "updated_at"), call.userId));
    return outcome;
}

} // namespace nodetool::daemon::server::rowwrites::detail
