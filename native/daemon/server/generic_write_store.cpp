#include "generic_write_store.h"

#include "document_live_store.h"
#include "generic_write.h"
#include "row_generic.h"
#include "save_sql.h"

#include <condition_variable>
#include <mutex>
#include <thread>
#include <utility>

#if defined(_WIN32)
#include <process.h>
#else
#include <unistd.h>
#endif

namespace nodetool::daemon::server {
namespace genericstore {
namespace {

using store::Statement;
using wire::ErrorCode;

RowWriteOutcome ensurePersonal(sqlite3* db, const std::string& userId) {
    const auto findPersonal = [&]() -> std::optional<savesql::Row> {
        Statement query(db, "SELECT * FROM projects WHERE user_id = ? AND kind = 'personal' ORDER BY created_at LIMIT 1");
        if (query.text(userId).row()) return query.all();
        return std::nullopt;
    };
    savesql::Transaction tx(db);
    if (!tx.open()) {
        RowWriteOutcome out;
        out.error = wire::WireError::make(ErrorCode::Busy, "the database is busy");
        return out;
    }
    if (findPersonal()) return {};

    const std::string now = store::nowIso();
    const std::string id = "personal:" + userId;
    Statement insert(db, "INSERT OR IGNORE INTO projects (id, user_id, name, kind, created_at, updated_at) "
                         "VALUES (?, ?, 'Personal', 'personal', ?, ?)");
    if (!insert.text(id).text(userId).text(now).text(now).done()) {
        RowWriteOutcome out;
        out.error = wire::WireError::make(ErrorCode::Internal, std::string("failed to create Personal project: ") + sqlite3_errmsg(db));
        return out;
    }
    const auto made = findPersonal();
    if (!made) {
        RowWriteOutcome out;
        out.error = wire::WireError::make(ErrorCode::Internal, "Unable to resolve Personal project");
        return out;
    }
    if (!tx.commit()) {
        RowWriteOutcome out;
        out.error = wire::WireError::make(ErrorCode::Internal, "the Personal project write did not commit");
        return out;
    }
    RowWriteOutcome out;
    wire::ChangeEvent event;
    event.kind = "project";
    event.id = savesql::textOf(*made, "id");
    event.projectId = event.id;
    event.change = wire::Change::Created;
    const std::string updatedAt = savesql::textOf(*made, "updated_at");
    if (!updatedAt.empty()) event.revision = wire::Revision{updatedAt, std::nullopt};
    event.ownerId = userId;
    out.events.push_back(std::move(event));
    return out;
}

} // namespace

RowWriteOutcome run(sqlite3* db, const RowWriteRequest& request, const DescriptorRegistry* registry) {
    if (rowgeneric::serves(request.method)) {
        return rowgeneric::write(db, request.userId, request.method, request.input, request.maxReplyBytes, registry);
    }
    if (request.method == kEnsurePersonal) {
        return ensurePersonal(db, request.userId);
    }
    RowWriteOutcome out;
    out.error = wire::WireError::make(ErrorCode::Unsupported, request.method + " is not supported");
    return out;
}

} // namespace genericstore

Result<std::unique_ptr<GenericWriteStore>> GenericWriteStore::open(const std::filesystem::path& database,
                                                                   std::shared_ptr<const DescriptorRegistry> registry,
                                                                   std::shared_ptr<FolderRoots> roots,
                                                                   filebatch::StagedRegistry stagedRegistry,
                                                                   std::shared_ptr<filebatch::Hooks> fileHooks,
                                                                   const char* vfsName) {
    std::string error;
    store::Db db = store::openDb(database, false, &error, vfsName);
    if (!db) return Error{Errc::Internal, "the generic write store cannot open the database: " + error, {}};
    (void)sqlite3_busy_timeout(db.get(), 30000);
    return std::make_unique<GenericWriteStore>(database, std::make_unique<store::Worker>(std::move(db)), std::move(registry),
                                               std::move(roots), std::move(stagedRegistry), std::move(fileHooks));
}

struct GenericWriteStore::TestHooks {
    std::mutex mutex;
    std::uint32_t holdMs = 0;
    std::string crashMutationId;
};

GenericWriteStore::GenericWriteStore(std::filesystem::path database, std::unique_ptr<store::Worker> worker,
                                     std::shared_ptr<const DescriptorRegistry> registry,
                                     std::shared_ptr<FolderRoots> roots,
                                     filebatch::StagedRegistry stagedRegistry,
                                     std::shared_ptr<filebatch::Hooks> fileHooks)
    : m_database(std::move(database)), m_registry(std::move(registry)), m_roots(std::move(roots)),
      m_stagedRegistry(std::move(stagedRegistry)), m_fileHooks(std::move(fileHooks)),
      m_testHooks(std::make_shared<TestHooks>()), m_pruneState(std::make_shared<genericwrite::PruneState>()),
      m_worker(std::move(worker)) {}

#if defined(NODETOOL_DAEMON_TEST_HOOKS)
void GenericWriteStore::holdAfterCommit(std::uint32_t ms) {
    std::lock_guard lock(m_testHooks->mutex);
    m_testHooks->holdMs = ms;
}

void GenericWriteStore::crashAfterCommit(std::string mutationId) {
    std::lock_guard lock(m_testHooks->mutex);
    m_testHooks->crashMutationId = std::move(mutationId);
}
#endif

void GenericWriteStore::submit(RowWriteRequest request, std::function<void(RowWriteOutcome)> done) {
    m_worker->post([database = m_database, registry = m_registry, roots = m_roots, stagedRegistry = m_stagedRegistry,
                    fileHooks = m_fileHooks, testHooks = m_testHooks, pruneState = m_pruneState, request = std::move(request),
                    done = std::move(done)](sqlite3* db) {
        const auto runPostCommitTestHooks = [&](const RowWriteOutcome& out) {
#if defined(NODETOOL_DAEMON_TEST_HOOKS)
            if (!out.error && !out.replayed) {
                std::uint32_t pauseMs = 0;
                std::string crashMut;
                {
                    std::lock_guard lock(testHooks->mutex);
                    pauseMs = std::exchange(testHooks->holdMs, 0);
                    crashMut = testHooks->crashMutationId;
                }
                if (!crashMut.empty()) {
                    const auto parsed = nlohmann::json::parse(request.input, nullptr, false);
                    if (parsed.is_object() && parsed.contains("mutationId") && parsed["mutationId"].is_string() &&
                        parsed["mutationId"].get_ref<const std::string&>() == crashMut) {
                        ::_exit(70);
                    }
                }
                if (pauseMs > 0) {
                    std::this_thread::sleep_for(std::chrono::milliseconds(pauseMs));
                }
            }
#else
            (void)out;
            (void)testHooks;
#endif
        };

        if (request.method == genericstore::kLiveSnapshotSerialized) {
            RowWriteOutcome out;
            const bool txOpen = savesql::exec(db, "BEGIN");
            if (!txOpen) {
                out.error = wire::WireError::make(wire::ErrorCode::Busy, "the read did not start");
            } else {
                const auto readRes = documentlive::runRead(
                    db, ReadRequest{request.userId, "documents.getSnapshot", request.input, request.maxReplyBytes, {}},
                    registry.get());
                (void)savesql::exec(db, "COMMIT");
                if (readRes.error) {
                    out.error = readRes.error;
                } else {
                    out.result = readRes.resultJson.empty() ? "{}" : readRes.resultJson;
                    out.payload = readRes.body;
                }
            }
            done(std::move(out));
            return;
        }
        if (request.method == genericstore::kFlushDirtyJson) {
            RowWriteOutcome out;
            const auto parsed = nlohmann::json::parse(request.input, nullptr, false);
            if (parsed.is_object()) {
                const std::string kind = store::stringOf(parsed, "kind");
                const std::string id = store::stringOf(parsed, "id");
                const FolderRoots emptyRoots;
                const FolderRoots& activeRoots = roots ? *roots : emptyRoots;
                if (auto err = documentlive::flushDirtyJsonRow(db, database, activeRoots, request.userId, kind, id,
                                                               stagedRegistry, fileHooks)) {
                    out.fileFailure = std::move(*err);
                }
            }
            done(std::move(out));
            return;
        }
        if (documentlive::servesWrite(request.method)) {
            if (!registry) {
                RowWriteOutcome out;
                out.error = wire::WireError::make(wire::ErrorCode::Internal, "descriptor registry is not initialized");
                done(std::move(out));
                return;
            }
            const FolderRoots emptyRoots;
            const FolderRoots& activeRoots = roots ? *roots : emptyRoots;
            RowWriteOutcome out = documentlive::runWrite(
                db, database, *registry, activeRoots,
                documentlive::WriteRequest{request.method, request.userId, request.writerInstance, request.input,
                                           request.binaryPayload, request.maxReplyBytes},
                stagedRegistry, fileHooks);
            runPostCommitTestHooks(out);
            done(std::move(out));
            return;
        }
        if (request.method == "rows.write") {
            if (!registry) {
                RowWriteOutcome out;
                out.error = wire::WireError::make(wire::ErrorCode::Internal, "descriptor registry is not initialized");
                done(std::move(out));
                return;
            }
            const FolderRoots emptyRoots;
            const FolderRoots& activeRoots = roots ? *roots : emptyRoots;
            RowWriteOutcome out = genericwrite::run(
                db, database, *registry, activeRoots,
                genericwrite::Request{request.userId, request.writerInstance, request.input, request.maxReplyBytes},
                stagedRegistry, fileHooks, pruneState.get());
            runPostCommitTestHooks(out);
            done(std::move(out));
            return;
        }
        done(genericstore::run(db, request, registry.get()));
    });
}

bool GenericWriteStore::flushAllDirtyJsonRows(std::chrono::steady_clock::time_point deadline, std::vector<std::string>* warnings) {
    struct FlushState {
        std::mutex mutex;
        std::condition_variable cv;
        bool finished = false;           // guarded by mutex
        std::vector<std::string> warns;  // guarded by mutex
    };
    auto state = std::make_shared<FlushState>();
    m_worker->post([database = m_database, roots = m_roots, stagedRegistry = m_stagedRegistry,
                    fileHooks = m_fileHooks, state](sqlite3* db) {
        const FolderRoots emptyRoots;
        const FolderRoots& activeRoots = roots ? *roots : emptyRoots;
        std::vector<std::string> localWarns;
        (void)documentlive::flushAllDirtyJsonRows(db, database, activeRoots, stagedRegistry, fileHooks, &localWarns);
        {
            std::lock_guard lock(state->mutex);
            state->warns = std::move(localWarns);
            state->finished = true;
        }
        state->cv.notify_all();
    });
    std::unique_lock lock(state->mutex);
    if (!state->cv.wait_until(lock, deadline, [&] { return state->finished; })) {
        return false;
    }
    if (warnings != nullptr) {
        warnings->insert(warnings->end(), state->warns.begin(), state->warns.end());
    }
    return true;
}

ShutdownStatus GenericWriteStore::shutdown(std::chrono::steady_clock::time_point deadline) { return m_worker->shutdown(deadline); }

} // namespace nodetool::daemon::server
