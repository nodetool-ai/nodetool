#include "save_store.h"

#include "save_files.h"
#include "save_kinds.h"
#include "save_sql.h"
#include "trigger_store.h"

#include "nodetool/daemon/transport.h"

#include <algorithm>
#include <cstdlib>
#include <exception>
#include <mutex>
#include <thread>
#include <utility>
#include <variant>

namespace nodetool::daemon::server {

// Thread-safe: `mutex` guards both fields. The IO thread arms them, the worker reads them.
struct SaveStore::Hooks {
    std::mutex mutex;
    std::string crashAfterCommit;
    std::uint32_t holdAfterCommitMs = 0;
};

namespace {

using savekinds::Kind;
using savekinds::KindInfo;
using savesql::Row;
using savesql::Savepoint;
using savesql::Statement;
using savesql::Transaction;
using wire::ErrorCode;
using Json = nlohmann::json;

// document_mutations rows kept per document, and for how long.
constexpr std::int64_t kMutationsKept = 32;
constexpr const char* kMutationAge = "-1 day";

bool hex32(std::string_view text) {
    return text.size() == 32 && std::all_of(text.begin(), text.end(), [](char c) { return (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'); });
}

SaveOutcome refused(wire::WireError error) {
    SaveOutcome out;
    out.error = std::move(error);
    return out;
}
SaveOutcome refused(ErrorCode code, std::string message, Json data = nullptr) {
    return refused(wire::WireError::make(code, std::move(message), std::move(data)));
}
SaveOutcome sqlFailure(sqlite3* db, const std::string& what) {
    return refused(ErrorCode::Internal, what + ": " + sqlite3_errmsg(db));
}

std::optional<Row> rowOf(sqlite3* db, const KindInfo& kind, const std::string& userId, const std::string& id) {
    Statement query(db, "SELECT * FROM " + std::string(kind.table) + " WHERE id = ? AND user_id = ?");
    if (!query.text(id).text(userId).row()) return std::nullopt;
    return query.all();
}

bool inScope(const SaveRequest& request, const std::string& projectId) {
    if (request.scopeAll) return true;
    const std::string answered = store::answeredProject(request.userId, projectId);
    return std::find(request.scopeProjects.begin(), request.scopeProjects.end(), answered) != request.scopeProjects.end();
}

SaveOutcome outsideScope(const std::string& what) {
    return refused(ErrorCode::GrantDenied, what + " is in a project outside the granted scope");
}

std::int64_t nextVersion(sqlite3* db, const std::string& table, const std::string& column, const std::string& id) {
    Statement query(db, "SELECT COALESCE(MAX(version), 0) + 1 AS next FROM " + table + " WHERE " + column + " = ?");
    return query.text(id).row() ? savesql::integerOf(query.all(), "next") : 1;
}

// One version row of `row`. `name` null stores NULL.
bool insertVersion(sqlite3* db, const KindInfo& kind, const Row& row, const std::optional<std::string>& name, const std::string& saveType,
                   const std::optional<std::string>& description) {
    const std::string id = savesql::textOf(row, "id");
    const std::string userId = savesql::textOf(row, "user_id");
    const savesql::Cell nameCell = name ? savesql::Cell(*name) : savesql::Cell(nullptr);
    const std::string versionId = transport::randomHex32();
    const std::string now = store::nowIso();
    switch (kind.kind) {
    case Kind::Timeline: {
        Statement insert(db, "INSERT INTO timeline_sequence_versions (id, timeline_id, user_id, name, version, save_type, fps, width, height, "
                             "duration_ms, document, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
        insert.text(versionId).text(id).text(userId).cell(nameCell).integer(nextVersion(db, "timeline_sequence_versions", "timeline_id", id)).text(saveType);
        for (const char* column : {"fps", "width", "height", "duration_ms", "document"}) insert.cell(savesql::cellOf(row, column));
        return insert.text(now).done();
    }
    case Kind::Sketch: {
        Statement insert(db, "INSERT INTO image_document_versions (id, image_document_id, user_id, name, version, save_type, width, height, "
                             "background_color, document, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
        insert.text(versionId).text(id).text(userId).cell(nameCell).integer(nextVersion(db, "image_document_versions", "image_document_id", id)).text(saveType);
        for (const char* column : {"width", "height", "background_color", "document"}) insert.cell(savesql::cellOf(row, column));
        return insert.text(now).done();
    }
    case Kind::Workflow: {
        Statement insert(db, "INSERT INTO nodetool_workflow_versions (id, workflow_id, user_id, version, created_at, name, description, graph, "
                             "save_type) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)");
        insert.text(versionId).text(id).text(userId).integer(nextVersion(db, "nodetool_workflow_versions", "workflow_id", id)).text(now);
        insert.text(name.value_or(savesql::textOf(row, "name"))).text(description.value_or(savesql::textOf(row, "description")));
        return insert.cell(savesql::cellOf(row, "graph")).text(saveType).done();
    }
    case Kind::JsScript: {
        Statement insert(db, "INSERT INTO js_script_versions (id, js_script_id, user_id, name, version, save_type, document, created_at) "
                             "VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
        insert.text(versionId).text(id).text(userId).cell(nameCell).integer(nextVersion(db, "js_script_versions", "js_script_id", id)).text(saveType);
        return insert.cell(savesql::cellOf(row, "document")).text(now).done();
    }
    default: return true;
    }
}

// Whether the newest autosave of the document is old enough for another one.
bool autosaveDue(sqlite3* db, const std::string& table, const std::string& column, const std::string& id) {
    // The autosave with the highest number, not the latest time: a clock can have gone back (newestAutosaveAt).
    Statement query(db, "SELECT (julianday('now') - julianday(created_at)) * 86400000.0 AS age FROM " + table + " WHERE " + column +
                            " = ? AND save_type = 'autosave' ORDER BY version DESC LIMIT 1");
    if (!query.text(id).row()) return true;
    const Row row = query.all();
    const savesql::Cell cell = savesql::cellOf(row, "age");
    const auto* age = std::get_if<double>(&cell);
    return age == nullptr || *age >= static_cast<double>(savekinds::kAutosaveVersionIntervalMs);
}

// Phase 2 step 8. An error rolls back only the savepoint. Returns the failure text.
std::optional<std::string> snapshot(sqlite3* db, const KindInfo& kind, const savekinds::Plan& plan, const Row& written) {
    const std::string id = savesql::textOf(written, "id");
    bool due = false;
    std::optional<std::string> description;
    std::optional<std::string> name;
    std::string saveType = "autosave";
    if (kind.kind == Kind::Timeline) due = plan.content && autosaveDue(db, "timeline_sequence_versions", "timeline_id", id);
    else if (kind.kind == Kind::Sketch) due = plan.content && autosaveDue(db, "image_document_versions", "image_document_id", id);
    else if (kind.kind == Kind::Workflow && plan.version) {
        due = true;
        saveType = plan.version->saveType;
        description = plan.version->description;
    }
    if (!due) return std::nullopt;
    Savepoint savepoint(db);
    if (!savepoint.open()) return std::string(sqlite3_errmsg(db));
    if (!insertVersion(db, kind, written, name, saveType, description)) return std::string(sqlite3_errmsg(db));
    savepoint.release();
    return std::nullopt;
}

// The names of the version that keeps a file edit a save replaces (the *_FILE_REPLACED_VERSION_NAME of the server).
constexpr const char* kReplacedFileName = "File edit replaced by a save";
constexpr const char* kReplacedWorkflowDescription = "The graph of the workflow file that a save in NodeTool replaced";

// The content of an edited project file as a version. A kind with no versions keeps nothing.
std::optional<std::string> keepFileEdit(sqlite3* db, const KindInfo& kind, const Row& edited) {
    const std::string name(kReplacedFileName);
    bool done = true;
    if (kind.kind == Kind::Timeline || kind.kind == Kind::Sketch) {
        done = insertVersion(db, kind, edited, name, "manual", std::nullopt);
    } else if (kind.kind == Kind::Workflow) {
        done = insertVersion(db, kind, edited, name, "checkpoint", std::string(kReplacedWorkflowDescription));
    } else if (kind.kind == Kind::JsScript) {
        const std::string id = savesql::textOf(edited, "id");
        Statement insert(db, "INSERT INTO js_script_versions (id, js_script_id, user_id, name, version, save_type, document, created_at) "
                             "VALUES (?, ?, ?, ?, ?, 'manual', ?, ?)");
        insert.text(transport::randomHex32()).text(id).text(savesql::textOf(edited, "user_id")).text(name);
        insert.integer(nextVersion(db, "js_script_versions", "js_script_id", id)).cell(savesql::cellOf(edited, "document"));
        done = insert.text(store::nowIso()).done();
    }
    return done ? std::nullopt : std::optional<std::string>(sqlite3_errmsg(db));
}

// maxAutosaves of a workflow save, when the body asks for a version.
std::optional<std::int64_t> workflowAutosavesOf(const KindInfo& kind, const savekinds::Body& body) {
    if (kind.kind != Kind::Workflow) return std::nullopt;
    const auto version = body.data.find("version");
    if (version == body.data.end() || !version->is_object()) return std::nullopt;
    const auto keep = version->find("maxAutosaves");
    if (keep == version->end() || !keep->is_number_integer()) return std::nullopt;
    return keep->get<std::int64_t>();
}

// Phase 3 step 3.
void prune(sqlite3* db, const KindInfo& kind, const std::string& id, std::optional<std::int64_t> workflowAutosaves, std::vector<SaveReport>& reports) {
    const auto keepNewest = [&](const std::string& table, const std::string& column, std::int64_t keep) {
        Statement remove(db, "DELETE FROM " + table + " WHERE " + column + " = ? AND save_type = 'autosave' AND id NOT IN (SELECT id FROM " + table +
                                 " WHERE " + column + " = ? AND save_type = 'autosave' ORDER BY version DESC LIMIT ?)");
        if (!remove.text(id).text(id).integer(std::max<std::int64_t>(keep, 0)).done()) reports.push_back({"prune snapshots", sqlite3_errmsg(db)});
    };
    if (kind.kind == Kind::Timeline) keepNewest("timeline_sequence_versions", "timeline_id", savekinds::kMaxAutosaveVersions);
    if (kind.kind == Kind::Sketch) keepNewest("image_document_versions", "image_document_id", savekinds::kMaxAutosaveVersions);
    if (kind.kind == Kind::Workflow && workflowAutosaves) keepNewest("nodetool_workflow_versions", "workflow_id", *workflowAutosaves);
    Statement old(db, "DELETE FROM document_mutations WHERE created_at < strftime('%Y-%m-%dT%H:%M:%fZ', 'now', ?)");
    Statement extra(db, "DELETE FROM document_mutations WHERE kind = ? AND document_id = ? AND id NOT IN (SELECT id FROM document_mutations "
                        "WHERE kind = ? AND document_id = ? ORDER BY created_at DESC, id DESC LIMIT ?)");
    const std::string name(kind.name);
    if (!old.text(kMutationAge).done() || !extra.text(name).text(id).text(name).text(id).integer(kMutationsKept).done()) {
        reports.push_back({"prune mutations", sqlite3_errmsg(db)});
    }
}

// What phase 2 hands to phase 3.
struct Committed {
    SaveOutcome outcome;
    std::optional<savefiles::LeftFile> leftFile;
    std::optional<std::int64_t> workflowAutosaves;
};

std::optional<savefiles::LeftFile> leftFileOf(const std::optional<std::string>& json) {
    if (!json) return std::nullopt;
    const Json value = Json::parse(*json, nullptr, false);
    if (!value.is_object() || !value.contains("file_path") || !value["file_path"].is_string()) return std::nullopt;
    return savefiles::LeftFile{value.value("project_id", std::string()), value["file_path"].get<std::string>(),
                               value.contains("file_hash") && value["file_hash"].is_string() ? value["file_hash"].get<std::string>() : std::string()};
}

// Phase 2: one write transaction.
Committed commitSave(sqlite3* db, const KindInfo& kind, const SaveRequest& request, const savekinds::Body& body) {
    Committed out;
    const std::string kindName(kind.name);
    const std::string table(kind.table);
    Transaction transaction(db);
    if (!transaction.open()) return {sqlFailure(db, "the save transaction did not begin"), {}, {}};

    // 1. The row, by exact id and owner (D2).
    // An SQL error is never read as "no row" (Statement::failed).
    std::optional<Row> stored;
    {
        Statement query(db, "SELECT * FROM " + table + " WHERE id = ? AND user_id = ?");
        if (query.text(request.id).text(request.userId).row()) stored = query.all();
        else if (query.failed()) return {sqlFailure(db, "the stored row was not read"), {}, {}};
    }
    if (!stored) return {refused(ErrorCode::NotFound, std::string(kind.notFound)), {}, {}};
    const std::string storedProject = savesql::textOf(*stored, "project_id");
    const std::string storedUpdatedAt = savesql::textOf(*stored, "updated_at");

    // 2. The scope of the session, on the stored project and on the target of a move.
    if (!inScope(request, storedProject)) return {outsideScope("the document"), {}, {}};
    const auto target = savekinds::moveTarget(kind, body);
    if (target && !inScope(request, *target)) return {outsideScope("the target project"), {}, {}};

    // 3. A known mutation replays its answer.
    if (!request.mutationId.empty()) {
        Statement known(db, "SELECT result_updated_at, schema_version, left_file_json FROM document_mutations WHERE kind = ? AND document_id = ? "
                            "AND mutation_id = ?");
        if (known.text(kindName).text(request.id).text(request.mutationId).row()) {
            const Row mutation = known.all();
            out.outcome.updatedAt = savesql::textOf(mutation, "result_updated_at");
            out.outcome.schemaVersion = savesql::integerOf(mutation, "schema_version");
            out.outcome.projectId = storedProject;
            out.outcome.replayed = true;
            out.leftFile = leftFileOf(savesql::optionalText(mutation, "left_file_json"));
            // The replay is the same request, so it prunes as the first run would have.
            out.workflowAutosaves = workflowAutosavesOf(kind, body);
            return out;
        }
        // A failed lookup must not run the save a second time.
        if (known.failed()) return {sqlFailure(db, "the mutation record was not read"), {}, {}};
    }

    // 4. Compare-and-set. A workflow answers its other refusals first, and the write compares.
    const auto conflict = [&] {
        return Committed{refused(ErrorCode::Conflict, std::string(kind.conflict), {{"currentUpdatedAt", storedUpdatedAt}}), {}, {}};
    };
    if (kind.kind != Kind::Workflow && request.baseUpdatedAt != storedUpdatedAt) return conflict();

    // 5 and 6. The schema version and the columns of the kind.
    auto planned = savekinds::planSave(kind, *stored, body, request.userId + ":" + request.editingInstance);
    if (auto* refusal = std::get_if<savekinds::Refusal>(&planned)) return {refused(std::move(refusal->error)), {}, {}};
    savekinds::Plan plan = std::get<savekinds::Plan>(std::move(planned));
    if (request.baseUpdatedAt != storedUpdatedAt) return conflict();
    const bool moves = target && *target != storedProject;
    if (moves && !store::isLoose(*target) && *target != "personal:" + request.userId) {
        Statement project(db, "SELECT 1 FROM projects WHERE id = ? AND user_id = ? AND deleted_at IS NULL");
        if (!project.text(*target).text(request.userId).row()) {
            if (project.failed()) return {sqlFailure(db, "the target project was not read"), {}, {}};
            return {refused(ErrorCode::NotFound, "Project not found"), {}, {}};
        }
    }
    if (moves && savesql::optionalText(*stored, "file_path")) {
        // The file stays in the folder the document leaves, for phase 3 to remove.
        out.leftFile = savefiles::LeftFile{storedProject, savesql::textOf(*stored, "file_path"), savesql::textOf(*stored, "file_hash")};
        plan.set.emplace_back("file_path", nullptr);
        plan.set.emplace_back("file_hash", nullptr);
        plan.set.emplace_back("file_error", nullptr);
    }
    if (request.restoreOf) {
        // keepBeforeRestore: the revision a restore replaces is a version, so the restore can be undone.
        const bool workflow = kind.kind == Kind::Workflow;
        const std::string label = "Before restore to v" + std::to_string(*request.restoreOf);
        if (!insertVersion(db, kind, *stored, workflow ? std::nullopt : std::optional<std::string>(label), workflow ? "checkpoint" : "restore",
                           workflow ? std::optional<std::string>(label) : std::nullopt)) {
            return {sqlFailure(db, "the revision before the restore was not kept"), {}, {}};
        }
    } else if (plan.keepRevision) {
        // D3: the revision another writer stored is kept as a version.
        const bool timeline = kind.kind == Kind::Timeline;
        const std::string label(savekinds::kKeptRevisionLabel);
        if (!insertVersion(db, kind, *stored, timeline ? std::optional<std::string>(label) : std::nullopt, timeline ? "manual" : "checkpoint",
                           timeline ? std::nullopt : std::optional<std::string>(label))) {
            return {sqlFailure(db, "the stored revision was not kept"), {}, {}};
        }
    }

    // 7. The conditional update.
    const std::string updatedAt = store::nextIsoAfter(storedUpdatedAt);
    std::string sql = "UPDATE " + table + " SET updated_at = ?";
    if (kind.revisionColumn) sql += ", revision = revision + 1";
    for (const auto& [column, value] : plan.set) sql += ", " + column + " = ?";
    sql += " WHERE id = ? AND user_id = ? AND updated_at = ?";
    {
        Statement update(db, sql);
        update.text(updatedAt);
        for (const auto& [column, value] : plan.set) update.cell(value);
        if (!update.text(request.id).text(request.userId).text(storedUpdatedAt).done()) return {sqlFailure(db, "the save was not written"), {}, {}};
        if (sqlite3_changes(db) == 0) return conflict();
    }
    const auto written = rowOf(db, kind, request.userId, request.id);
    if (!written) return {sqlFailure(db, "the written row was not read"), {}, {}};

    if (kind.kind == Kind::Workflow) {
        if (!triggers::syncWorkflowTriggers(db, request.userId, request.id, savesql::textOf(*written, "graph"))) {
            return {sqlFailure(db, "the workflow triggers were not synced"), {}, {}};
        }
    }

    // 8. The snapshot, best effort.
    // A restore takes none: its content is the restored version, and the revision it replaced was kept above.
    if (request.restoreOf) {
    } else if (auto failure = snapshot(db, kind, plan, *written)) out.outcome.afterCommit.push_back({"snapshot", std::move(*failure)});
    if (plan.version) out.workflowAutosaves = plan.version->maxAutosaves;

    // 9. D1: with no set, a Node server reads the references from the stored content.
    for (const char* refs : {"nodetool_document_ref_sets", "nodetool_document_refs"}) {
        Statement remove(db, std::string("DELETE FROM ") + refs + " WHERE document_type = ? AND document_id = ? AND version_id = ''");
        if (!remove.text(kindName).text(request.id).done()) return {sqlFailure(db, "the reference set was not deleted"), {}, {}};
    }

    // 10. The mutation record.
    const std::int64_t schemaVersion = kind.versioned ? savesql::integerOf(*written, "schema_version") : 0;
    if (!request.mutationId.empty()) {
        Statement record(db, "INSERT INTO document_mutations (id, kind, document_id, mutation_id, result_updated_at, schema_version, stripped_json, "
                             "left_file_json, created_at) VALUES (?, ?, ?, ?, ?, ?, '[]', ?, ?)");
        record.text(transport::randomHex32()).text(kindName).text(request.id).text(request.mutationId).text(updatedAt).integer(schemaVersion);
        if (out.leftFile) {
            record.text(Json{{"project_id", out.leftFile->projectId}, {"file_path", out.leftFile->path}, {"file_hash", out.leftFile->hash}}.dump());
        } else {
            record.cell(nullptr);
        }
        if (!record.text(store::nowIso()).done()) return {sqlFailure(db, "the mutation was not recorded"), {}, {}};
    }
    if (!transaction.commit()) return {sqlFailure(db, "the save did not commit"), {}, {}};

    out.outcome.updatedAt = updatedAt;
    out.outcome.schemaVersion = schemaVersion;
    out.outcome.projectId = savesql::textOf(*written, "project_id");
    return out;
}

// Phase 3: from the written row. It can run again, and a failure is reported without failing the save.
void afterCommit(sqlite3* db, const saves::Context& context, const KindInfo& kind, const SaveRequest& request, Committed& committed,
                 const std::optional<Json>& ops) {
    SaveOutcome& outcome = committed.outcome;
    savefiles::FileContext files{db, context.database, request.userId, context.roots, {}};
    files.keepEdit = [db](const KindInfo& edited, const Row& row) { return keepFileEdit(db, edited, row); };
    if (committed.leftFile) {
        if (auto failure = savefiles::removeLeftFile(files, kind, request.id, *committed.leftFile, outcome.replayed)) {
            outcome.afterCommit.push_back({"file", std::move(*failure)});
        }
    }
    if (auto failure = savefiles::writeProjectFile(files, kind, request.id)) outcome.afterCommit.push_back({"file", std::move(*failure)});

    // A save that a later one has passed is silent.
    const auto row = rowOf(db, kind, request.userId, request.id);
    if (!row) {
        outcome.afterCommit.push_back({"stored row", "the saved document is gone"});
    } else if (savesql::textOf(*row, "updated_at") == outcome.updatedAt) {
        wire::ChangeEvent event;
        event.kind = std::string(kind.wireName);
        event.id = request.id;
        event.projectId = store::answeredProject(request.userId, savesql::textOf(*row, "project_id"));
        event.change = wire::Change::Updated;
        event.revision = wire::Revision{outcome.updatedAt, outcome.schemaVersion != 0 ? std::optional<std::int64_t>(outcome.schemaVersion) : std::nullopt};
        event.ownerId = request.userId;
        // A replay sends the event of its revision again, and an editor merged its ops with the first one.
        if (!outcome.replayed) event.ops = ops;
        outcome.events.push_back(std::move(event));
    }
    prune(db, kind, request.id, committed.workflowAutosaves, outcome.afterCommit);
}

} // namespace

SaveOutcome saves::run(sqlite3* db, const Context& context, const SaveRequest& request) {
    // Phase 1: the input.
    const KindInfo* kind = savekinds::findKind(request.kind);
    if (kind == nullptr) return refused(ErrorCode::Validation, "unknown document kind " + request.kind);
    if (!request.mutationId.empty() && !hex32(request.mutationId)) return refused(ErrorCode::Validation, "A mutation id is 32 lowercase hex characters");
    auto checked = savekinds::checkBody(*kind, {request.id, request.baseUpdatedAt, request.mutationId, request.editingInstance}, request.payload);
    if (auto* refusal = std::get_if<savekinds::Refusal>(&checked)) return refused(std::move(refusal->error));

    const savekinds::Body& body = std::get<savekinds::Body>(checked);
    Committed committed = commitSave(db, *kind, request, body);
    if (committed.outcome.error) return std::move(committed.outcome);
    if (context.afterCommit) context.afterCommit(request);
    afterCommit(db, context, *kind, request, committed, body.ops);
    return std::move(committed.outcome);
}

Result<std::unique_ptr<SaveStore>> SaveStore::open(Options options) {
    std::string error;
    auto db = store::openDb(options.database, false, &error);
    if (!db) return Error{Errc::Internal, "the save store did not open the database: " + error, {}};
    // A reader of another process can hold the database for a moment.
    (void)sqlite3_busy_timeout(db.get(), 30000);
    auto worker = std::make_unique<store::Worker>(std::move(db));
    return std::make_unique<SaveStore>(std::move(options), std::move(worker));
}

SaveStore::SaveStore(Options options, std::unique_ptr<store::Worker> worker)
    : m_options(std::move(options)), m_hooks(std::make_shared<Hooks>()), m_worker(std::move(worker)) {}

SaveStore::~SaveStore() = default;

bool SaveStore::serves(std::string_view kind) noexcept { return savekinds::findKind(kind) != nullptr; }

void SaveStore::submit(SaveRequest request, std::function<void(SaveOutcome)> done) {
    // The job holds values and shared state, never this object (rule 12).
    m_worker->post([request = std::move(request), done = std::move(done), database = m_options.database, roots = m_options.roots,
                    hooks = m_hooks](sqlite3* db) {
        saves::Context context;
        context.database = database;
        if (roots) context.roots = *roots->snapshot().folders;
        context.afterCommit = [&hooks](const SaveRequest& saved) {
            std::string crash;
            std::uint32_t holdMs = 0;
            {
                const std::lock_guard lock(hooks->mutex);
                crash = hooks->crashAfterCommit;
                holdMs = std::exchange(hooks->holdAfterCommitMs, 0U);
            }
            // After the commit, before the work that follows it (9.3).
            if (!crash.empty() && saved.mutationId == crash) std::_Exit(71);
            if (holdMs != 0) std::this_thread::sleep_for(std::chrono::milliseconds(holdMs));
        };
        // No exception leaves the job: the caller always gets one outcome.
        SaveOutcome outcome;
        try {
            outcome = saves::run(db, context, request);
        } catch (const std::exception& error) {
            outcome = refused(ErrorCode::Internal, std::string("the save failed: ") + error.what());
        } catch (...) {
            outcome = refused(ErrorCode::Internal, "the save failed");
        }
        done(std::move(outcome));
    });
}

void SaveStore::crashAfterCommit(std::string mutationId) {
    const std::lock_guard lock(m_hooks->mutex);
    m_hooks->crashAfterCommit = std::move(mutationId);
}

void SaveStore::holdAfterCommit(std::uint32_t ms) {
    const std::lock_guard lock(m_hooks->mutex);
    m_hooks->holdAfterCommitMs = ms;
}

ShutdownStatus SaveStore::shutdown(std::chrono::steady_clock::time_point deadline) { return m_worker->shutdown(deadline); }

} // namespace nodetool::daemon::server
