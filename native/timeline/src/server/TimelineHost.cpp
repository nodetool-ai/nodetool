#include "server/TimelineHost.h"

#include "server/sync/ResourceChangeClient.h"

#include <nodetool/documents/local.h>
#include <nodetool/documents/server.h>
#include <nodetool/media/local.h>
#include <nodetool/media/remote.h>
#include <nodetool/rows/local.h>
#include <nodetool/rows/server.h>
#include <nodetool/session/transport.h>

#include <QCryptographicHash>
#include <utility>

namespace nt::server {
namespace {

nodetool::documents::DocumentGrants allDocumentGrants(const std::string& ownerId) {
    using nodetool::documents::DocumentKind;
    nodetool::documents::DocumentGrants grants;
    grants.ownerId = ownerId;
    grants.readDocuments = {
        DocumentKind::Workflow,
        DocumentKind::Script,
        DocumentKind::Storyboard,
        DocumentKind::ImageDocument,
        DocumentKind::Timeline,
    };
    grants.writeDocuments = grants.readDocuments;
    return grants;
}

nodetool::rows::RowGrants allRowGrants(const std::string& ownerId) {
    using nodetool::rows::DocumentKind;
    using nodetool::rows::Kind;
    nodetool::rows::RowGrants grants;
    grants.ownerId = ownerId;
    grants.readRows = {
        Kind::Asset,
        Kind::Workflow,
        Kind::Job,
        Kind::Thread,
        Kind::Message,
        Kind::Script,
        Kind::Storyboard,
        Kind::ImageDocument,
        Kind::Timeline,
        Kind::Entity,
        Kind::Project,
        Kind::Setting,
    };
    grants.readDocuments = {
        DocumentKind::Workflow,
        DocumentKind::Script,
        DocumentKind::Storyboard,
        DocumentKind::ImageDocument,
        DocumentKind::Timeline,
    };
    return grants;
}

nodetool::ShutdownStatus worstStatus(nodetool::ShutdownStatus a, nodetool::ShutdownStatus b) noexcept {
    if (a == nodetool::ShutdownStatus::TimedOut || b == nodetool::ShutdownStatus::TimedOut) {
        return nodetool::ShutdownStatus::TimedOut;
    }
    return nodetool::ShutdownStatus::Complete;
}

std::vector<std::string> defaultKnownSecretNames() {
    return {
        "OPENAI_API_KEY",
        "ANTHROPIC_API_KEY",
        "GEMINI_API_KEY",
        "FAL_KEY",
        "REPLICATE_API_TOKEN",
        "ELEVENLABS_API_KEY",
        "HF_TOKEN",
        "OPENROUTER_API_KEY",
        "GROQ_API_KEY",
        "DEEPSEEK_API_KEY",
        "MISTRAL_API_KEY",
        "XAI_API_KEY",
        "KIE_API_KEY",
        "HIGGSFIELD_API_KEY",
        "RUNPOD_API_KEY",
    };
}

}  // namespace

QString formatWriterLockError(const nodetool::Error& error, const std::filesystem::path& dataDir) {
    if (error.code == nodetool::Errc::Busy) {
        const auto dirUtf8 = dataDir.u8string();
        const QString dir = QString::fromUtf8(reinterpret_cast<const char*>(dirUtf8.data()),
                                              static_cast<qsizetype>(dirUtf8.size()));
        if (!dir.isEmpty()) {
            return QStringLiteral(
                       "Another NodeTool app is currently using this local data folder (%1). "
                       "Close the other NodeTool app and try again.")
                .arg(dir);
        }
        return QStringLiteral(
            "Another NodeTool app is currently using this local data folder. "
            "Close the other NodeTool app and try again.");
    }
    return error.message.empty()
               ? QStringLiteral("Could not open the local NodeTool datastore.")
               : QString::fromStdString(error.message);
}

TimelineHost::TimelineHost(PrivateTag, HostMode mode) : m_mode(mode) {}

TimelineHost::~TimelineHost() {
    (void)shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2));
}

bool TimelineHost::holdsWriterLock() const noexcept {
    if (m_mode != HostMode::Local) { return false; }
    return (m_datastore && m_datastore->holdsWriterLock()) || m_fallbackWriterLock.isLocked();
}

nodetool::Result<std::shared_ptr<TimelineHost>> TimelineHost::openLocal(LocalHostOptions options) {
    const std::string userId = options.userId.empty() ? std::string("1") : options.userId;
    const std::filesystem::path lockDir =
        !options.database.empty() ? options.database.parent_path() : options.dataDir;

    nodetool::datastore::DatastoreOptions dsOpts;
    dsOpts.dataDir = options.dataDir;
    dsOpts.database = options.database;
    dsOpts.writeModuleDir = options.writeModuleDir;
    dsOpts.readModuleDir = options.readModuleDir;
    dsOpts.writeBytecode = std::move(options.writeBytecode);
    dsOpts.writeManifest = std::move(options.writeManifest);
    dsOpts.readBytecode = std::move(options.readBytecode);
    dsOpts.readManifest = std::move(options.readManifest);
    dsOpts.userId = userId;
    dsOpts.projectFolders = options.projectFolders;
    dsOpts.instanceId = options.instanceId;
    dsOpts.appName = options.appName.empty() ? std::string("nodetool-timeline") : options.appName;

    auto openedStore = nodetool::datastore::Datastore::open(std::move(dsOpts));
    if (!openedStore) {
        auto err = openedStore.error();
        if (err.code == nodetool::Errc::Busy) {
            err.message = formatWriterLockError(err, lockDir).toStdString();
        }
        return err;
    }

    auto host = std::make_shared<TimelineHost>(PrivateTag{}, HostMode::Local);
    host->m_datastore = std::move(openedStore).value();
    host->m_dataDir = lockDir.empty() ? host->m_datastore->databasePath().parent_path() : lockDir;
    host->m_userId = QString::fromStdString(userId);

    // If neither write nor read guest modules were configured, Datastore released its
    // transient startup lock; hold writer.lock directly for single-app exclusion.
    if (!host->m_datastore->holdsWriterLock()) {
        auto fallbackLock = nodetool::datastore::WriterLock::acquire(
            host->m_dataDir, std::string(host->m_datastore->instanceId()),
            options.appName.empty() ? std::string("nodetool-timeline") : options.appName);
        if (!fallbackLock) {
            auto err = fallbackLock.error();
            if (err.code == nodetool::Errc::Busy) {
                err.message = formatWriterLockError(err, host->m_dataDir).toStdString();
            }
            (void)host->shutdown();
            return err;
        }
        host->m_fallbackWriterLock = std::move(fallbackLock).value();
    }

    nodetool::documents::local::LocalDocumentsOptions docOpts;
    docOpts.grants = allDocumentGrants(userId);
    auto openedDocs = nodetool::documents::local::open(host->m_datastore, std::move(docOpts));
    if (!openedDocs) {
        (void)host->shutdown();
        return openedDocs.error();
    }
    host->m_documents = std::shared_ptr<nodetool::documents::Documents>(std::move(openedDocs).value());

    auto openedRows = nodetool::rows::local::open(host->m_datastore, allRowGrants(userId));
    if (!openedRows) {
        (void)host->shutdown();
        return openedRows.error();
    }
    host->m_rows = std::shared_ptr<nodetool::rows::Rows>(std::move(openedRows).value());

    nodetool::media::local::Options mediaOpts;
    mediaOpts.workThreads = 2;
    mediaOpts.resolveAsset = std::move(options.resolveAsset);
    mediaOpts.resolvePackage = std::move(options.resolvePackage);
    nodetool::MediaGrants mediaGrants;
    mediaGrants.ownerId = userId;
    mediaGrants.readAssetMedia = true;
    mediaGrants.readPackageMedia = true;
    mediaGrants.mediaRoots = std::move(options.mediaRoots);
    for (const auto& folder : options.projectFolders) {
        mediaGrants.mediaRoots.push_back(folder);
    }
    if (!host->m_dataDir.empty()) {
        mediaGrants.mediaRoots.push_back(host->m_dataDir);
    }
    auto openedMedia = nodetool::media::local::open(std::move(mediaOpts), std::move(mediaGrants));
    if (!openedMedia) {
        (void)host->shutdown();
        return openedMedia.error();
    }
    host->m_media = std::shared_ptr<nodetool::MediaStore>(std::move(openedMedia).value());

    if (host->m_datastore->hasWriteProcedure("settings.list")) {
        host->m_settings = std::shared_ptr<nodetool::Settings>(
            nodetool::settings::module(host->m_datastore->writeCaller()));
    } else {
        auto store = options.memorySettings ? std::move(options.memorySettings) : nodetool::settings::memoryStore();
        host->m_settings = std::shared_ptr<nodetool::Settings>(nodetool::settings::memory(std::move(store)));
    }

    auto secretItems = options.secretItems ? std::move(options.secretItems) : nodetool::secrets::keychainItems();
    if (!secretItems) {
        secretItems = nodetool::secrets::memoryItems();
    }
    auto secretNames = options.knownSecretNames.empty() ? defaultKnownSecretNames() : std::move(options.knownSecretNames);
    host->m_secrets = std::shared_ptr<nodetool::Secrets>(
        nodetool::secrets::local(std::move(secretItems), std::move(secretNames), std::move(options.secretChecker)));

    return host;
}

nodetool::Result<std::shared_ptr<TimelineHost>> TimelineHost::openRemote(RemoteHostOptions options) {
    std::shared_ptr<nodetool::session::ServerSession> session = std::move(options.session);
    bool ownsSession = options.ownsSessionShutdown;

    if (!session) {
        if (!options.baseUrl.isValid() || options.baseUrl.host().isEmpty()) {
            return nodetool::Error{nodetool::Errc::Invalid, "Remote TimelineHost requires a valid server URL", "baseUrl"};
        }
        const std::string accountKey = [&]() -> std::string {
            if (!options.accountKey.isEmpty()) { return options.accountKey.toStdString(); }
            if (options.token.isEmpty()) { return "1"; }
            const QByteArray h =
                QCryptographicHash::hash(options.token.toUtf8(), QCryptographicHash::Sha256).toHex().left(12);
            return std::string("token-") + h.toStdString();
        }();

        nodetool::session::SessionOptions sessionOpts;
        sessionOpts.baseUrl = options.baseUrl.toEncoded().toStdString();
        sessionOpts.token = options.token.toStdString();
        sessionOpts.accountKey = accountKey;
        sessionOpts.expectedInstance = options.expectedInstance.toStdString();
        sessionOpts.authorizer = options.authorizer;
        sessionOpts.connections = options.connections;
        auto created = nodetool::session::ServerSession::create(std::move(sessionOpts));
        if (!created) {
            return created.error();
        }
        session = std::move(created).value();
        ownsSession = true;
    }

    auto host = std::make_shared<TimelineHost>(PrivateTag{}, HostMode::Remote);
    host->m_session = session;
    host->m_ownsSessionShutdown = ownsSession;
    host->m_baseUrl = options.baseUrl.isValid()
                          ? options.baseUrl
                          : QUrl::fromEncoded(QByteArray::fromStdString(session->baseUrl()));
    host->m_token = !options.token.isEmpty() ? options.token : QString::fromStdString(session->token());
    host->m_expectedInstance = !options.expectedInstance.isEmpty()
                                   ? options.expectedInstance
                                   : QString::fromStdString(session->expectedInstance());
    host->m_userId = QString::fromStdString(session->accountKey());

    nodetool::documents::server::ServerOptions docOpts;
    docOpts.baseUrl = session->baseUrl();
    docOpts.token = session->token();
    docOpts.accountKey = session->accountKey();
    docOpts.expectedInstance = session->expectedInstance();
    docOpts.authorizer = session->authorizer();
    docOpts.workThreads = 2;
    docOpts.session = session;
    auto openedDocs = nodetool::documents::server::open(std::move(docOpts), allDocumentGrants(session->accountKey()));
    if (!openedDocs) {
        (void)host->shutdown();
        return openedDocs.error();
    }
    host->m_documents = std::shared_ptr<nodetool::documents::Documents>(std::move(openedDocs).value());

    nodetool::rows::server::ServerOptions rowOpts;
    rowOpts.baseUrl = session->baseUrl();
    rowOpts.token = session->token();
    rowOpts.accountKey = session->accountKey();
    rowOpts.expectedInstance = session->expectedInstance();
    rowOpts.authorizer = session->authorizer();
    rowOpts.workThreads = 2;
    rowOpts.session = session;
    auto openedRows = nodetool::rows::server::open(std::move(rowOpts), allRowGrants(session->accountKey()));
    if (!openedRows) {
        (void)host->shutdown();
        return openedRows.error();
    }
    host->m_rows = std::shared_ptr<nodetool::rows::Rows>(std::move(openedRows).value());

    host->m_settings = std::shared_ptr<nodetool::Settings>(nodetool::settings::server(session));
    host->m_secrets = std::shared_ptr<nodetool::Secrets>(nodetool::secrets::server(
        [session](std::string procedure, std::string input, bool mutation) {
            return session->callTrpc(std::move(procedure), std::move(input), mutation);
        }));

    if (!options.cacheRoot.isEmpty()) {
        nodetool::media::remote::Options mediaOpts;
        mediaOpts.baseUrl = session->baseUrl();
        mediaOpts.token = session->token();
        mediaOpts.accountKey = session->accountKey();
        mediaOpts.authorizer = session->authorizer();
        mediaOpts.cacheRoot = options.cacheRoot.toStdString();
        mediaOpts.sharedFolders = std::move(options.sharedFolders);
        mediaOpts.workThreads = 2;
        mediaOpts.transport = nodetool::session::makeTransport(
            session->client(),
            /*ownsClientShutdown=*/false,
            std::chrono::seconds(30),
            session->egressPolicy());
        nodetool::MediaGrants mediaGrants;
        mediaGrants.ownerId = session->accountKey();
        mediaGrants.readAssetMedia = true;
        mediaGrants.readPackageMedia = true;
        auto openedMedia = nodetool::media::remote::open(std::move(mediaOpts), std::move(mediaGrants));
        if (!openedMedia) {
            (void)host->shutdown();
            return openedMedia.error();
        }
        host->m_media = std::shared_ptr<nodetool::MediaStore>(std::move(openedMedia).value());
    }

    return host;
}

std::unique_ptr<sync::ResourceChangeClient> TimelineHost::createChangeClient(
    const QString& timelineId,
    const QUrl& overrideUrl,
    const QString& resourceType,
    QObject* parent) const {
    if (m_mode != HostMode::Remote || !m_session) {
        return nullptr;
    }
    const QUrl base = overrideUrl.isEmpty() ? m_baseUrl : overrideUrl;
    auto client = std::make_unique<sync::ResourceChangeClient>(base, timelineId, m_token, resourceType, parent);
    client->setSession(m_session);
    return client;
}

nodetool::ShutdownStatus TimelineHost::shutdown(std::chrono::steady_clock::time_point deadline) {
    std::lock_guard lock(m_shutdownMutex);
    if (m_shutdownDone) {
        return nodetool::ShutdownStatus::Complete;
    }
    m_shutdownDone = true;

    nodetool::ShutdownStatus status = nodetool::ShutdownStatus::Complete;
    m_secrets.reset();
    m_settings.reset();
    if (m_media) {
        status = worstStatus(status, m_media->shutdown(deadline));
        m_media.reset();
    }
    if (m_rows) {
        status = worstStatus(status, m_rows->shutdown(deadline));
        m_rows.reset();
    }
    if (m_documents) {
        status = worstStatus(status, m_documents->shutdown(deadline));
        m_documents.reset();
    }
    if (m_datastore) {
        status = worstStatus(status, m_datastore->shutdown(deadline));
        m_datastore.reset();
    }
    m_fallbackWriterLock.release();
    if (m_session) {
        if (m_ownsSessionShutdown) {
            status = worstStatus(status, m_session->shutdown(deadline));
        }
        m_session.reset();
    }
    return status;
}

}  // namespace nt::server
