#include "writer_owner.h"

#include "server_probe.h"

#include <nodetool/documents/server.h>

#include <system_error>
#include <utility>

namespace nodetool::documents::local::internal {
namespace {

Result<std::shared_ptr<Documents>> openLoopbackServer(std::string baseUrl, std::string expectedInstance,
                                                      std::string token, DocumentGrants grants) {
    server::ServerOptions opts;
    opts.baseUrl = std::move(baseUrl);
    opts.expectedInstance = std::move(expectedInstance);
    opts.token = std::move(token);
    opts.connections = 4;
    opts.workThreads = 1;
    auto opened = server::open(std::move(opts), std::move(grants));
    if (!opened) return opened.error();
    return std::shared_ptr<Documents>(std::move(opened).value());
}

Result<std::shared_ptr<WriteLane>> openLockedWriteLane(const LocalOptions& options, const std::filesystem::path& dataDir,
                                                       const std::string& ownerId, const std::string& instanceId) {
    WriterLock lock;
    if (options.requireSingleWriter) {
        auto acquired = WriterLock::acquire(dataDir, instanceId);
        if (!acquired) return acquired.error();
        lock = std::move(acquired).value();
    }
    WriteLaneOptions writeOpts{options.writeBytecode, options.writeManifest, options.database,
                               ownerId,               options.writeHeapBytes, options.projectFolders};
    return std::shared_ptr<WriteLane>(WriteLane::open(std::move(writeOpts), std::move(lock)));
}

} // namespace

WriterOwner::WriterOwner(LocalOptions options, std::filesystem::path dataDir, std::string instanceId,
                         DocumentGrants grants, BackendMode mode, std::shared_ptr<WriteLane> writes,
                         std::shared_ptr<Documents> server, Error refusal)
    : m_options(std::move(options)), m_dataDir(std::move(dataDir)), m_instanceId(std::move(instanceId)),
      m_modeAtomic(mode), m_mode(mode), m_writes(std::move(writes)), m_server(std::move(server)),
      m_refusal(std::move(refusal)), m_grants(std::move(grants)) {}

Result<std::shared_ptr<WriterOwner>> WriterOwner::open(LocalOptions options, DocumentGrants grants,
                                                       std::string instanceId) {
    if (grants.ownerId.empty()) {
        return Error{Errc::Invalid, "local Documents needs DocumentGrants::ownerId", "ownerId"};
    }
    std::error_code fsError;
    if (!std::filesystem::is_regular_file(options.database, fsError)) {
        return Error{Errc::NotFound, "no NodeTool database at " + options.database.string(), "database"};
    }
    const std::filesystem::path dataDir = options.database.parent_path();

    // Probe for a live local server BEFORE acquiring writer.lock or touching SQLite.
    const auto probe =
        probeLocalDataDir(dataDir, options.localServerPort, options.localServerBaseUrl, options.probeTimeout);
    if (probe.status == ReadyStatus::MatchedInstance) {
        auto serverDocs = openLoopbackServer(probe.baseUrl, probe.instanceSecret, options.serverToken, grants);
        if (!serverDocs) return serverDocs.error();
        Error serverRefusal{Errc::ServerOwnsFolder,
                            "local server owns this data folder; local SQLite write module is inactive", "documents"};
        return std::make_shared<WriterOwner>(std::move(options), dataDir, std::move(instanceId), std::move(grants),
                                             BackendMode::Server, nullptr, std::move(serverDocs).value(),
                                             std::move(serverRefusal));
    }

    if (probe.status == ReadyStatus::OlderServer) {
        Error refusal{Errc::ServerOwnsFolder, "a local server without change_log owns this folder", "documents"};
        return std::make_shared<WriterOwner>(std::move(options), dataDir, std::move(instanceId), std::move(grants),
                                             BackendMode::Refused, nullptr, nullptr, std::move(refusal));
    }

    Error refusal{Errc::Unsupported, "local document writes are not configured", "documents"};
    if (options.writeBytecode.empty()) {
        return std::make_shared<WriterOwner>(std::move(options), dataDir, std::move(instanceId), std::move(grants),
                                             BackendMode::Refused, nullptr, nullptr, std::move(refusal));
    }
    if (!hasLocalWriteSchema(options.database)) {
        refusal = Error{Errc::SchemaMismatch, "the database has no change_log or document_mutations", "database"};
        return std::make_shared<WriterOwner>(std::move(options), dataDir, std::move(instanceId), std::move(grants),
                                             BackendMode::Refused, nullptr, nullptr, std::move(refusal));
    }

    auto writes = openLockedWriteLane(options, dataDir, grants.ownerId, instanceId);
    if (!writes) return writes.error();
    return std::make_shared<WriterOwner>(std::move(options), dataDir, std::move(instanceId), std::move(grants),
                                         BackendMode::Local, std::move(writes).value(), nullptr, std::move(refusal));
}

std::shared_ptr<WriterOwner> WriterOwner::fromExisting(std::shared_ptr<WriteLane> writes, Error refusal,
                                                       DocumentGrants grants, std::string instanceId) {
    const BackendMode mode = writes ? BackendMode::Local : BackendMode::Refused;
    return std::make_shared<WriterOwner>(LocalOptions{}, std::filesystem::path{}, std::move(instanceId),
                                         std::move(grants), mode, std::move(writes), nullptr, std::move(refusal));
}

ActiveBackend WriterOwner::snapshot() const {
    std::lock_guard lock(m_mutex);
    return ActiveBackend{m_mode, m_writes, m_server, m_refusal};
}

bool WriterOwner::holdsWriterLock() const {
    std::shared_ptr<WriteLane> writes;
    {
        std::lock_guard lock(m_mutex);
        writes = m_writes;
    }
    return writes && writes->holdsWriterLock();
}

DocumentGrants WriterOwner::grants() const {
    std::lock_guard lock(m_mutex);
    return m_grants;
}

void WriterOwner::setProject(std::string projectId) {
    std::shared_ptr<Documents> serverDocs;
    {
        std::lock_guard lock(m_mutex);
        m_grants.projectId = projectId;
        serverDocs = m_server;
    }
    if (serverDocs) serverDocs->setProject(std::move(projectId));
}

ShutdownStatus WriterOwner::releaseActive(std::chrono::steady_clock::time_point deadline, Error nextRefusal) {
    std::shared_ptr<WriteLane> writes;
    std::shared_ptr<Documents> serverDocs;
    {
        std::lock_guard lock(m_mutex);
        writes = std::exchange(m_writes, nullptr);
        serverDocs = std::exchange(m_server, nullptr);
        m_mode = BackendMode::Refused;
        m_modeAtomic.store(BackendMode::Refused, std::memory_order_release);
        m_refusal = std::move(nextRefusal);
    }
    const auto writeStatus = writes ? writes->shutdown(deadline) : ShutdownStatus::Complete;
    const auto serverStatus = serverDocs ? serverDocs->shutdown(deadline) : ShutdownStatus::Complete;
    return (writeStatus == ShutdownStatus::Complete && serverStatus == ShutdownStatus::Complete)
               ? ShutdownStatus::Complete
               : ShutdownStatus::TimedOut;
}

Result<void> WriterOwner::switchToServer(std::string baseUrl, std::string expectedInstance,
                                         std::chrono::steady_clock::time_point deadline) {
    const auto stopped =
        releaseActive(deadline, Error{Errc::Busy, "switching to local server backend", "documents", true});
    if (stopped != ShutdownStatus::Complete) {
        return Error{Errc::Timeout, "timed out releasing local writer before switching to server", "documents", true};
    }
    DocumentGrants currentGrants;
    {
        std::lock_guard lock(m_mutex);
        if (m_shuttingDown) {
            return Error{Errc::Cancelled, "Documents is shutting down", {}};
        }
        currentGrants = m_grants;
    }
    auto serverDocs = openLoopbackServer(std::move(baseUrl), std::move(expectedInstance), m_options.serverToken,
                                         std::move(currentGrants));
    if (!serverDocs) return serverDocs.error();
    auto opened = std::move(serverDocs).value();
    {
        std::lock_guard lock(m_mutex);
        if (m_shuttingDown) {
            // Shut down outside the lock below.
        } else {
            m_server = std::move(opened);
            m_mode = BackendMode::Server;
            m_modeAtomic.store(BackendMode::Server, std::memory_order_release);
            m_refusal = Error{Errc::ServerOwnsFolder,
                              "local server owns this data folder; local SQLite write module is inactive", "documents"};
            return {};
        }
    }
    if (opened) (void)opened->shutdown(deadline);
    return Error{Errc::Cancelled, "Documents is shutting down", {}};
}

Result<void> WriterOwner::switchToLocal(std::chrono::steady_clock::time_point deadline) {
    const auto stopped =
        releaseActive(deadline, Error{Errc::Busy, "switching to local SQLite backend", "documents", true});
    if (stopped != ShutdownStatus::Complete) {
        return Error{Errc::Timeout, "timed out releasing active backend before switching to local", "documents", true};
    }
    DocumentGrants currentGrants;
    {
        std::lock_guard lock(m_mutex);
        if (m_shuttingDown) {
            return Error{Errc::Cancelled, "Documents is shutting down", {}};
        }
        currentGrants = m_grants;
    }
    if (m_options.writeBytecode.empty()) {
        return Error{Errc::Unsupported, "local document writes are not configured", "documents"};
    }
    if (!hasLocalWriteSchema(m_options.database)) {
        return Error{Errc::SchemaMismatch, "the database has no change_log or document_mutations", "database"};
    }
    auto writes = openLockedWriteLane(m_options, m_dataDir, currentGrants.ownerId, m_instanceId);
    if (!writes) return writes.error();
    auto opened = std::move(writes).value();
    {
        std::lock_guard lock(m_mutex);
        if (!m_shuttingDown) {
            m_writes = std::move(opened);
            m_mode = BackendMode::Local;
            m_modeAtomic.store(BackendMode::Local, std::memory_order_release);
            return {};
        }
    }
    if (opened) (void)opened->shutdown(deadline);
    return Error{Errc::Cancelled, "Documents is shutting down", {}};
}

ShutdownStatus WriterOwner::shutdown(std::chrono::steady_clock::time_point deadline) {
    {
        std::lock_guard lock(m_mutex);
        m_shuttingDown = true;
    }
    return releaseActive(deadline, Error{Errc::Cancelled, "Documents is shutting down", {}});
}

} // namespace nodetool::documents::local::internal
