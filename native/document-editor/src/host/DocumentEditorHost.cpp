#include "host/DocumentEditorHost.h"

#include "host/BackendUtil.h"
#include "core/DocumentEmbeds.h"
#include "runtime/ChatSession.h"

#include <nodetool/documents/local.h>
#include <nodetool/documents/server.h>
#include <nodetool/media/remote.h>
#include <nodetool/qt/receiver.h>
#include <nodetool/rows/local.h>
#include <nodetool/rows/server.h>
#include <nodetool/rows/typed.h>

#if defined(NODETOOL_DOCUMENT_EDITOR_DAEMON)
#include <nodetool/daemon/client.h>
#endif

#include <QCoreApplication>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QJsonValue>
#include <QThread>

#include <algorithm>
#include <chrono>
#include <cstring>
#include <span>
#include <utility>

namespace nt::document_editor::host {

namespace {

using nodetool::Bytes;
using nodetool::Error;
using nodetool::Errc;
using nodetool::MediaGrants;
using nodetool::MediaLease;
using nodetool::MediaRef;
using nodetool::MediaRequest;
using nodetool::MediaUse;
using nodetool::Priority;
using nodetool::Result;
using nodetool::documents::DocumentGrants;
using nodetool::documents::DocumentKind;
using detail::bytesToQByteArray;
using detail::firstNonEmptyString;

constexpr auto kShutdownTimeout = std::chrono::seconds(2);

QString qStringFromPath(const std::filesystem::path &path) {
    if (path.empty()) {
        return {};
    }
    const auto utf8 = path.u8string();
    return QString::fromUtf8(
        reinterpret_cast<const char *>(utf8.data()),  // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): UTF-8 path
        static_cast<qsizetype>(utf8.size()));
}

bool isLowerHex32(const QString &value) {
    if (value.size() != 32) {
        return false;
    }
    for (const QChar ch : value) {
        const ushort code = ch.unicode();
        const bool digit = (code >= '0' && code <= '9');
        const bool hex = (code >= 'a' && code <= 'f');
        if (!digit && !hex) {
            return false;
        }
    }
    return true;
}


void shutdownServicesSync(DocumentHostServices &services,
                          std::chrono::steady_clock::time_point deadline) {
    if (services.ownsRowsShutdown && services.rows) {
        (void)services.rows->shutdown(deadline);
    }
    if (services.ownsDocumentsShutdown && services.documents) {
        (void)services.documents->shutdown(deadline);
    }
    if (services.ownsMediaShutdown && services.media) {
        (void)services.media->shutdown(deadline);
    }
    if (services.ownsDatastoreShutdown && services.datastore) {
        (void)services.datastore->shutdown(deadline);
    }
#if defined(NODETOOL_DOCUMENT_EDITOR_DAEMON)
    if (services.ownsDaemonShutdown && services.daemon) {
        // Closes the connection, which is the editor's lease on the daemon.
        (void)services.daemon->shutdown(deadline);
    }
#endif
    if (services.ownsSessionShutdown && services.session) {
        (void)services.session->shutdown(deadline);
    }
    services = {};
}

bool hasOwnedShutdown(const DocumentHostServices &services) noexcept {
    return (services.ownsRowsShutdown && services.rows) ||
           (services.ownsDocumentsShutdown && services.documents) ||
           (services.ownsMediaShutdown && services.media) ||
           (services.ownsDatastoreShutdown && services.datastore) ||
           (services.ownsDaemonShutdown && services.daemon) ||
           (services.ownsSessionShutdown && services.session);
}

QString versionRouterFor(DocumentKind kind) {
    switch (kind) {
    case DocumentKind::Workflow:
        return QStringLiteral("workflow");
    case DocumentKind::Script:
        return QStringLiteral("script");
    case DocumentKind::Storyboard:
        return QStringLiteral("storyboard");
    case DocumentKind::ImageDocument:
        return QStringLiteral("image_document");
    case DocumentKind::Timeline:
        return QStringLiteral("timeline");
    case DocumentKind::JsScript:
        return QStringLiteral("jsscript");
    case DocumentKind::Application:
        return QStringLiteral("application");
    }
    return QStringLiteral("script");
}

}  // namespace

Result<DocumentHostServices> openLocalDocumentServices(LocalDocumentHostOptions options) {
    DocumentHostServices services;

    std::shared_ptr<nodetool::datastore::Datastore> datastore = std::move(options.datastore);
    bool ownsDatastore = options.ownsDatastoreShutdown;
    // A Datastore the caller opened is in process whatever the owner says.
    const bool useDaemon =
        !datastore && (options.owner == LocalOwner::Daemon ||
                       (options.owner == LocalOwner::Auto &&
                        qEnvironmentVariable("NODETOOL_DAEMON") != QStringLiteral("0")));
#if defined(NODETOOL_DOCUMENT_EDITOR_DAEMON)
    std::shared_ptr<nodetool::daemon::Client> daemon;
    if (useDaemon) {
        if (options.database.empty() && options.dataDir.empty()) {
            return Error{Errc::Invalid, "A local document host needs a data folder or a database", "dataDir"};
        }
        nodetool::daemon::ConnectOptions connect;
        connect.database = !options.database.empty() ? options.database : options.dataDir / "nodetool.sqlite3";
        connect.userId = options.userId;
        connect.appName = options.appName;
        connect.instanceId = options.instanceId;
        connect.want = {"store.generic.v1", "rows.replace_refs.v1", "rows.read.v1", "changes.v1"};
        auto connected = nodetool::daemon::Client::connect(std::move(connect));
        if (!connected) {
            return connected.error();
        }
        daemon = std::move(connected).value();
    }
#else
    if (useDaemon) {
        return Error{Errc::Unsupported, "This build has no NodeTool daemon client", "NODETOOL_DAEMON"};
    }
#endif
    if (!datastore && !useDaemon) {
        nodetool::datastore::DatastoreOptions dsOpts;
        dsOpts.dataDir = options.dataDir;
        dsOpts.database = options.database;
        dsOpts.writeModuleDir = options.writeModuleDir;
        dsOpts.readModuleDir = options.readModuleDir;
        dsOpts.writeBytecode = std::move(options.writeBytecode);
        dsOpts.writeManifest = std::move(options.writeManifest);
        dsOpts.readBytecode = std::move(options.readBytecode);
        dsOpts.readManifest = std::move(options.readManifest);
        dsOpts.userId = options.userId;
        dsOpts.projectFolders = options.projectFolders;
        dsOpts.instanceId = options.instanceId;
        dsOpts.appName = options.appName;
        auto opened = nodetool::datastore::Datastore::open(std::move(dsOpts));
        if (!opened) {
            return opened.error();
        }
        datastore = std::move(opened).value();
        ownsDatastore = true;
    }

    DocumentGrants docGrants;
    docGrants.ownerId = options.userId;
    docGrants.projectId = options.projectId;
    docGrants.readDocuments = {
        DocumentKind::Workflow,
        DocumentKind::Script,
        DocumentKind::Storyboard,
        DocumentKind::ImageDocument,
        DocumentKind::Timeline,
    };
    docGrants.writeDocuments = docGrants.readDocuments;

#if defined(NODETOOL_DOCUMENT_EDITOR_DAEMON)
    if (daemon) {
        services.documents = nodetool::daemon::openDocuments(daemon, docGrants);
        services.ownsDocumentsShutdown = true;
        if (daemon->supports("store.generic.v1")) {
            services.settings = std::shared_ptr<nodetool::Settings>(nodetool::settings::module(daemon->moduleCall()));
            // Holds the connection: the call can outlive the services bundle by one operation.
            services.versions = [daemon](DocumentKind kind, std::string id) {
                return nodetool::daemon::documentVersions(*daemon, kind, std::move(id));
            };
        }
        services.daemon = daemon;
        services.ownsDaemonShutdown = true;
    }
#endif
    if (datastore) {
        auto openedDocs = nodetool::documents::local::LocalDocuments::open(datastore, std::move(docGrants));
        if (!openedDocs) {
            if (ownsDatastore) {
                (void)datastore->shutdown(std::chrono::steady_clock::now() + kShutdownTimeout);
            }
            return openedDocs.error();
        }
        services.documents = std::shared_ptr<nodetool::documents::Documents>(std::move(openedDocs).value());
        services.ownsDocumentsShutdown = true;
        if (datastore->hasReadProcedure("versions.list")) {
            // Weak: the bundle owns the Datastore, and a late call finds it gone.
            services.versions = [weak = std::weak_ptr(datastore)](DocumentKind kind, std::string id) -> nodetool::Op<Bytes> {
                auto store = weak.lock();
                if (!store) {
                    nodetool::Completion<Bytes> gone;
                    auto op = gone.operation();
                    gone.complete(Error{Errc::Cancelled, "the local datastore is closed", {}});
                    return op;
                }
                QJsonObject input;
                input.insert(QStringLiteral("documentId"), QString::fromStdString(id));
                input.insert(QStringLiteral("documentType"), versionRouterFor(kind));
                return store->callRead("versions.list",
                                       QJsonDocument(input).toJson(QJsonDocument::Compact).toStdString(),
                                       Priority::Default);
            };
        }
    }

    nodetool::rows::RowGrants rowGrants;
    rowGrants.ownerId = options.userId;
    rowGrants.projectId = options.projectId;
    rowGrants.readRows = {
        nodetool::rows::Kind::Asset,
        nodetool::rows::Kind::Workflow,
        nodetool::rows::Kind::Script,
        nodetool::rows::Kind::Storyboard,
        nodetool::rows::Kind::ImageDocument,
        nodetool::rows::Kind::Timeline,
        nodetool::rows::Kind::Project,
    };
    rowGrants.readDocuments = {
        nodetool::rows::DocumentKind::Workflow,
        nodetool::rows::DocumentKind::Script,
        nodetool::rows::DocumentKind::Storyboard,
        nodetool::rows::DocumentKind::ImageDocument,
        nodetool::rows::DocumentKind::Timeline,
    };
#if defined(NODETOOL_DOCUMENT_EDITOR_DAEMON)
    if (daemon) {
        services.rows = nodetool::daemon::openRows(daemon, rowGrants);
        services.ownsRowsShutdown = true;
    }
#endif
    if (datastore) {
        auto openedRows = nodetool::rows::local::LocalRows::open(datastore, std::move(rowGrants));
        if (openedRows) {
            services.rows = std::shared_ptr<nodetool::rows::Rows>(std::move(openedRows).value());
            services.ownsRowsShutdown = true;
        }
    }

    // The file of a Markdown asset is read from its project folder (MarkdownAssetBackend).
    options.mediaRoots.insert(options.mediaRoots.end(), options.projectFolders.begin(), options.projectFolders.end());
    if (!options.mediaRoots.empty() || options.resolveAsset || options.resolvePackage) {
        nodetool::media::local::Options mediaOpts;
        mediaOpts.resolveAsset = std::move(options.resolveAsset);
        mediaOpts.resolvePackage = std::move(options.resolvePackage);
        MediaGrants mediaGrants;
        mediaGrants.ownerId = options.userId;
        mediaGrants.projectId = options.projectId;
        mediaGrants.readAssetMedia = true;
        mediaGrants.readPackageMedia = true;
        mediaGrants.mediaRoots = std::move(options.mediaRoots);
        auto openedMedia = nodetool::media::local::open(std::move(mediaOpts), std::move(mediaGrants));
        if (!openedMedia) {
            shutdownServicesSync(services, std::chrono::steady_clock::now() + kShutdownTimeout);
            if (ownsDatastore && datastore) {
                (void)datastore->shutdown(std::chrono::steady_clock::now() + kShutdownTimeout);
            }
            return openedMedia.error();
        }
        services.media = std::shared_ptr<nodetool::MediaStore>(std::move(openedMedia).value());
        services.ownsMediaShutdown = true;
    }

    services.datastore = std::move(datastore);
    services.ownsDatastoreShutdown = ownsDatastore;
    return services;
}

Result<DocumentHostServices> openRemoteDocumentServices(RemoteDocumentHostOptions options) {
    DocumentHostServices services;

    std::shared_ptr<nodetool::session::ServerSession> session = std::move(options.session);
    bool ownsSession = options.ownsSessionShutdown;
    if (!session) {
        nodetool::session::SessionOptions sessOpts;
        sessOpts.baseUrl = options.baseUrl;
        sessOpts.token = options.token;
        sessOpts.accountKey = options.accountKey;
        sessOpts.expectedInstance = options.expectedInstance;
        sessOpts.authorizer = options.authorizer;
        sessOpts.connections = options.connections;
        auto opened = nodetool::session::ServerSession::create(std::move(sessOpts));
        if (!opened) {
            return opened.error();
        }
        session = std::move(opened).value();
        ownsSession = true;
    }

    DocumentGrants docGrants;
    docGrants.ownerId = options.ownerId;
    docGrants.projectId = options.projectId;
    docGrants.readDocuments = {
        DocumentKind::Workflow,
        DocumentKind::Script,
        DocumentKind::Storyboard,
        DocumentKind::ImageDocument,
        DocumentKind::Timeline,
    };
    docGrants.writeDocuments = docGrants.readDocuments;

    nodetool::documents::server::ServerOptions docOpts;
    docOpts.baseUrl = session->baseUrl();
    docOpts.token = session->token();
    docOpts.accountKey = session->accountKey();
    docOpts.expectedInstance = session->expectedInstance();
    docOpts.authorizer = session->authorizer();
    docOpts.session = session;
    auto openedDocs = nodetool::documents::server::open(std::move(docOpts), std::move(docGrants));
    if (!openedDocs) {
        if (ownsSession) {
            (void)session->shutdown(std::chrono::steady_clock::now() + kShutdownTimeout);
        }
        return openedDocs.error();
    }
    services.documents = std::shared_ptr<nodetool::documents::Documents>(std::move(openedDocs).value());
    services.ownsDocumentsShutdown = true;

    nodetool::rows::RowGrants rowGrants;
    rowGrants.ownerId = options.ownerId;
    rowGrants.projectId = options.projectId;
    rowGrants.readRows = {
        nodetool::rows::Kind::Asset,
        nodetool::rows::Kind::Workflow,
        nodetool::rows::Kind::Script,
        nodetool::rows::Kind::Storyboard,
        nodetool::rows::Kind::ImageDocument,
        nodetool::rows::Kind::Timeline,
        nodetool::rows::Kind::Project,
    };
    rowGrants.readDocuments = {
        nodetool::rows::DocumentKind::Workflow,
        nodetool::rows::DocumentKind::Script,
        nodetool::rows::DocumentKind::Storyboard,
        nodetool::rows::DocumentKind::ImageDocument,
        nodetool::rows::DocumentKind::Timeline,
    };
    nodetool::rows::server::ServerOptions rowOpts;
    rowOpts.baseUrl = session->baseUrl();
    rowOpts.token = session->token();
    rowOpts.accountKey = session->accountKey();
    rowOpts.expectedInstance = session->expectedInstance();
    rowOpts.authorizer = session->authorizer();
    rowOpts.session = session;
    auto openedRows = nodetool::rows::server::open(std::move(rowOpts), std::move(rowGrants));
    if (!openedRows) {
        shutdownServicesSync(services, std::chrono::steady_clock::now() + kShutdownTimeout);
        if (ownsSession) {
            (void)session->shutdown(std::chrono::steady_clock::now() + kShutdownTimeout);
        }
        return openedRows.error();
    }
    services.rows = std::shared_ptr<nodetool::rows::Rows>(std::move(openedRows).value());
    services.ownsRowsShutdown = true;

    if (!options.cacheRoot.empty()) {
        nodetool::media::remote::Options mediaOpts;
        mediaOpts.baseUrl = session->baseUrl();
        mediaOpts.token = session->token();
        mediaOpts.accountKey = session->accountKey();
        mediaOpts.authorizer = session->authorizer();
        mediaOpts.cacheRoot = std::move(options.cacheRoot);
        mediaOpts.sharedFolders = std::move(options.sharedFolders);
        mediaOpts.connections = options.connections;
        MediaGrants mediaGrants;
        mediaGrants.ownerId = options.ownerId;
        mediaGrants.projectId = options.projectId;
        mediaGrants.readAssetMedia = true;
        mediaGrants.readPackageMedia = true;
        auto openedMedia = nodetool::media::remote::open(std::move(mediaOpts), std::move(mediaGrants));
        if (!openedMedia) {
            shutdownServicesSync(services, std::chrono::steady_clock::now() + kShutdownTimeout);
            if (ownsSession) {
                (void)session->shutdown(std::chrono::steady_clock::now() + kShutdownTimeout);
            }
            return openedMedia.error();
        }
        services.media = std::shared_ptr<nodetool::MediaStore>(std::move(openedMedia).value());
        services.ownsMediaShutdown = true;
    }

    services.session = std::move(session);
    services.ownsSessionShutdown = ownsSession;
    return services;
}

void retireDocumentHostServicesAsync(DocumentHostServices services) {
    if (!hasOwnedShutdown(services)) {
        return;
    }
    auto *app = QCoreApplication::instance();
    if (!app) {
        shutdownServicesSync(services, std::chrono::steady_clock::now() + kShutdownTimeout);
        return;
    }
    auto *thread = QThread::create(  // NOLINT(cppcoreguidelines-owning-memory): deleted via deleteLater on finished
        [owned = std::move(services)]() mutable {
            shutdownServicesSync(owned, std::chrono::steady_clock::now() + kShutdownTimeout);
        });
    QObject::connect(thread, &QThread::finished, thread, &QObject::deleteLater);
    thread->moveToThread(app->thread());
    QObject::connect(app, &QObject::destroyed, thread, [thread]() { thread->wait(); }, Qt::DirectConnection);
    thread->start();
}

DocumentEditorHost::DocumentEditorHost(DocumentController *controller, QObject *parent)
    : QObject(parent),
      m_controller(controller),
      m_receiverAnchor(new QObject()),  // NOLINT(cppcoreguidelines-owning-memory): detached anchor destroyed via deleteLater() in destructor
      m_receiver(nodetool::qt::Receiver::create(m_receiverAnchor)) {
    if (m_controller) {
        QPointer<DocumentEditorHost> self(this);
        m_controller->setSaveCallback(
            [self](const DocumentSaveRequest &request, SaveCompletion completion) {
                if (!self) {
                    if (completion) {
                        DocumentSaveResult res;
                        res.ok = false;
                        res.retryable = false;
                        res.error = QStringLiteral("Host detached");
                        completion(res);
                    }
                    return;
                }
                self->handleSaveRequest(request, std::move(completion));
            });
        m_controller->setFetchLatestCallback([self](FetchLatestCompletion completion) {
            if (!self) {
                if (completion) {
                    DocumentFetchResult res;
                    res.ok = false;
                    res.error = QStringLiteral("Host detached");
                    completion(res);
                }
                return;
            }
            self->handleFetchLatest(std::move(completion));
        });

        m_controllerConnections.push_back(connect(
            m_controller, &DocumentController::documentIdChanged, this, [self]() {
                if (self) {
                    self->syncChatHostContext();
                }
            }));
        m_controllerConnections.push_back(connect(
            m_controller, &DocumentController::fileNameChanged, this, [self]() {
                if (self) {
                    self->syncChatHostContext();
                }
            }));
        m_controllerConnections.push_back(connect(
            m_controller, &DocumentController::selectionChanged, this, [self]() {
                if (self) {
                    self->syncChatHostContext();
                }
            }));
        m_controllerConnections.push_back(connect(
            m_controller, &DocumentController::directApplyChanged, this, [self]() {
                if (self) {
                    self->syncChatHostContext();
                }
            }));
        m_controllerConnections.push_back(connect(
            m_controller, &DocumentController::snapshotsModeChanged, this, [self]() {
                if (self && self->m_controller && self->m_controller->snapshotsMode()) {
                    self->refreshSnapshots();
                }
            }));
        m_controllerConnections.push_back(connect(
            m_controller, &DocumentController::selectedSnapshotVersionChanged, this, [self]() {
                if (self) {
                    self->handleSnapshotSelected();
                }
            }));
        m_controllerConnections.push_back(connect(
            m_controller, &DocumentController::createSnapshotRequested, this, [self]() {
                if (self) {
                    self->handleCreateSnapshotRequested();
                }
            }));
        m_controllerConnections.push_back(connect(
            m_controller, &DocumentController::manualSnapshotRequested, this, [self]() {
                if (self) {
                    self->handleCreateSnapshotRequested();
                }
            }));
        m_controllerConnections.push_back(connect(
            m_controller, &DocumentController::renameSnapshotRequested, this,
            [self](int version, const QString &name) {
                if (self) {
                    self->handleRenameSnapshotRequested(version, name);
                }
            }));
        m_controllerConnections.push_back(connect(
            m_controller, &DocumentController::restoreSnapshotRequested, this,
            [self](int version) {
                if (self) {
                    self->handleRestoreSnapshotRequested(version);
                }
            }));
        m_controllerConnections.push_back(connect(
            m_controller, &DocumentController::deleteSnapshotRequested, this,
            [self](int version) {
                if (self) {
                    self->handleDeleteSnapshotRequested(version);
                }
            }));
    }
}


DocumentEditorHost::~DocumentEditorHost() {
    ++m_generation;
    if (m_controller) {
        m_controller->clearDeferredProposals();
    }
    setRestoringState(false);
    detachChatSession();
    cancelAllTasks();
    m_backend.reset();
    m_mediaLeases.clear();

    for (const auto &conn : m_controllerConnections) {
        QObject::disconnect(conn);
    }
    m_controllerConnections.clear();
    if (m_controller) {
        m_controller->setSaveCallback({});
        m_controller->setFetchLatestCallback({});
    }

    m_receiver.reset();
    if (m_receiverAnchor) {
        m_receiverAnchor->deleteLater();
        m_receiverAnchor = nullptr;
    }

    DocumentHostServices toRetire = std::move(m_services);
    m_services = {};
    retireDocumentHostServicesAsync(std::move(toRetire));
}

void DocumentEditorHost::attachServices(DocumentHostServices services) {
    detachServices();
    m_services = std::move(services);
    if (!m_documentId.isEmpty()) {
        m_backend = makeBackend();
        startWatch();
    }
}

void DocumentEditorHost::detachServices() {
    ++m_generation;
    if (m_controller) {
        m_controller->clearDeferredProposals();
    }
    setRestoringState(false);
    cancelAllTasks();
    m_backend.reset();
    m_mediaLeases.clear();

    DocumentHostServices toRetire = std::move(m_services);
    m_services = {};
    retireDocumentHostServicesAsync(std::move(toRetire));
}

void DocumentEditorHost::attachChatSession(nt::chat::ChatSession *chatSession) {
    detachChatSession();
    if (!chatSession) {
        return;
    }
    m_chatSession = chatSession;

    QPointer<DocumentEditorHost> self(this);
    m_chatSession->setBeforeSendHook([self](std::function<void(bool ok)> done) {
        if (!self || !self->m_controller) {
            if (done) {
                done(true);
            }
            return;
        }
        self->m_controller->flushAsync(
            [done = std::move(done)](bool ok, const QString & /*error*/) {
                if (done) {
                    done(ok);
                }
            });
    });

    m_chatConnections.push_back(connect(
        m_chatSession, &nt::chat::ChatSession::documentProposalReceived, this,
        [self](const QVariantMap &proposal) {
            if (self) {
                self->handleChatProposal(proposal);
            }
        }));
    m_chatConnections.push_back(connect(
        m_chatSession, &nt::chat::ChatSession::textGenerated, this,
        [self](const QString &requestId, const QString &text, const QString &error) {
            if (self) {
                self->handleChatTextGenerated(requestId, text, error);
            }
        }));

    syncChatHostContext();
}

void DocumentEditorHost::detachChatSession() {
    cancelSelectionAssist();
    for (const auto &conn : m_chatConnections) {
        QObject::disconnect(conn);
    }
    m_chatConnections.clear();
    if (m_chatSession) {
        m_chatSession->setBeforeSendHook(nullptr);
    }
    m_chatSession = nullptr;
}

void DocumentEditorHost::openDocument(const QString &documentId, DocumentKind kind) {
    open(documentId, kind, false);
}

void DocumentEditorHost::openMarkdownAsset(const QString &assetId) {
    open(assetId, DocumentKind::Script, true);
}

std::unique_ptr<DocumentBackend> DocumentEditorHost::makeBackend() const {
    if (m_markdownAsset) {
        MarkdownAssetBackendOptions options;
        options.assetId = m_documentId;
        options.rows = m_services.rows;
        options.media = m_services.media;
        options.daemon = m_services.daemon;
        options.receiver = m_receiver;
        return makeMarkdownAssetBackend(std::move(options));
    }
    DocumentKindBackendOptions options;
    options.kind = m_documentKind;
    options.documentId = m_documentId;
    if (m_controller && m_controller->syncController()) {
        options.editingInstance = m_controller->syncController()->writerInstance();
    }
    options.documents = m_services.documents;
    options.rows = m_services.rows;
    options.session = m_services.session;
    options.versions = m_services.versions;
    options.daemon = m_services.daemon;
    options.receiver = m_receiver;
    return makeDocumentKindBackend(std::move(options));
}

void DocumentEditorHost::open(const QString &documentId, DocumentKind kind, bool markdownAsset) {
    ++m_generation;
    cancelAllTasks();
    m_backend.reset();
    m_mediaLeases.clear();
    m_snapshotContents.clear();
    m_documentId = documentId;
    m_documentKind = kind;
    m_markdownAsset = markdownAsset;
    m_backend = makeBackend();

    QPointer<DocumentEditorHost> self(this);
    m_backend->load([self, documentId](bool ok, const BackendDocument &document, const QString &error) {
        if (!self) {
            return;
        }
        if (!ok) {
            self->setRestoringState(false);
            emit self->documentOpenFailed(documentId, error);
            return;
        }
        if (self->m_controller) {
            self->m_controller->loadDocument(
                documentId, document.fileName, document.markdown, document.updatedAt, document.knownBlocksJson);
            self->m_controller->setExpectedContentHash(document.contentHash);
        }
        self->setRestoringState(false);
        self->startWatch();
        self->syncChatHostContext();
        emit self->documentOpened(documentId, document.updatedAt);
    });
}

void DocumentEditorHost::closeDocument() {
    ++m_generation;
    if (m_controller) {
        m_controller->clearDeferredProposals();
    }
    setRestoringState(false);
    cancelAllTasks();
    m_backend.reset();
    m_mediaLeases.clear();
    m_snapshotContents.clear();
    m_documentId.clear();
    cancelSelectionAssist();
    syncChatHostContext();
}

void DocumentEditorHost::resolveEmbedPreview(const QString &embedSrc) {
    const QString assetId = extractAssetId(embedSrc);
    if (assetId.isEmpty()) {
        emit embedMediaFailed(embedSrc, QStringLiteral("Invalid asset embed reference."));
        return;
    }

    const quint64 generation = m_generation;
    QPointer<DocumentEditorHost> self(this);

    if (m_services.rows) {
        auto rowTask =
            m_services.rows
                ->get(nodetool::rows::Kind::Asset, assetId.toStdString(), Priority::Interactive)
                .then(m_receiver, [self, generation, assetId](Result<Bytes> res) {
                    if (!self || self->m_generation != generation || !res) {
                        return;
                    }
                    const auto decoded = nodetool::rows::decodeAsset(res.value());
                    if (decoded) {
                        const auto &asset = decoded.value();
                        QVariantMap metadata;
                        metadata.insert(QStringLiteral("id"), QString::fromStdString(asset.id));
                        metadata.insert(QStringLiteral("name"), QString::fromStdString(asset.name));
                        metadata.insert(
                            QStringLiteral("content_type"),
                            QString::fromStdString(asset.content_type));
                        if (asset.parent_id.has_value()) {
                            metadata.insert(
                                QStringLiteral("parent_id"),
                                QString::fromStdString(*asset.parent_id));
                        }
                        emit self->embedMetadataResolved(
                            assetId,
                            QString::fromStdString(asset.name),
                            QString::fromStdString(asset.content_type),
                            metadata);
                        return;
                    }
                    // Fallback to raw JSON object if custom test asset payload omits optional fields.
                    const QJsonDocument doc = QJsonDocument::fromJson(bytesToQByteArray(res.value()));
                    if (doc.isObject()) {
                        const QJsonObject obj = doc.object();
                        emit self->embedMetadataResolved(
                            assetId,
                            firstNonEmptyString(obj, {"name", "title"}),
                            firstNonEmptyString(obj, {"content_type", "contentType"}),
                            obj.toVariantMap());
                    }
                });
        trackTask(std::move(rowTask));
    }

    if (m_services.media) {
        MediaRef ref{MediaRef::Kind::Asset, assetId.toStdString()};
        MediaRequest req{MediaUse::Picture, Priority::Interactive};
        auto mediaTask =
            m_services.media->acquire(std::move(ref), req)
                .then(m_receiver, [self, generation, assetId](Result<MediaLease> res) {
                    if (!self || self->m_generation != generation) {
                        return;
                    }
                    if (!res) {
                        emit self->embedMediaFailed(
                            assetId, QString::fromStdString(res.error().message));
                        return;
                    }
                    // Shared lease handle kept in m_mediaLeases so compatibilityPath stays pinned.
                    auto lease = std::make_shared<MediaLease>(std::move(res).value());
                    const QString contentType =
                        QString::fromUtf8(lease->contentType().data(),
                                          static_cast<qsizetype>(lease->contentType().size()));
                    const auto size = static_cast<qint64>(lease->size());
                    const QString localPath =
                        self->m_services.media
                            ? qStringFromPath(self->m_services.media->compatibilityPath(*lease))
                            : QString{};
                    self->m_mediaLeases.insert(assetId, std::move(lease));
                    emit self->embedMediaResolved(assetId, localPath, contentType, size);
                });
        trackTask(std::move(mediaTask));
    }
}


void DocumentEditorHost::refreshDocumentMetadata() {
    if (!m_backend || m_documentId.isEmpty()) {
        return;
    }
    const QString docId = m_documentId;
    QPointer<DocumentEditorHost> self(this);
    m_backend->metadata([self, docId](const QVariantMap &metadata) {
        if (self) {
            emit self->documentMetadataResolved(docId, metadata);
        }
    });
}

void DocumentEditorHost::refreshSnapshots() {
    if (!m_backend || m_documentId.isEmpty()) {
        return;
    }
    QPointer<DocumentEditorHost> self(this);
    m_backend->listVersions(
        [self](bool ok, const std::vector<DocumentSnapshotEntry> &versions, const QString &error) {
            if (!self) {
                return;
            }
            if (!ok) {
                emit self->snapshotOperationFailed(error);
                return;
            }
            // A list carries no content. The rows keep the content this host loaded.
            std::vector<DocumentSnapshotEntry> entries = versions;
            for (auto &entry : entries) {
                if (entry.content.isEmpty()) {
                    entry.content = self->m_snapshotContents.value(entry.version);
                } else {
                    self->m_snapshotContents.insert(entry.version, entry.content);
                }
            }
            if (self->m_controller) {
                self->m_controller->setSnapshotsList(entries);
            }
            emit self->snapshotsRefreshed(static_cast<int>(entries.size()));
        });
}

void DocumentEditorHost::loadSnapshotContent(int version) {
    if (!m_backend || m_documentId.isEmpty() || version <= 0) {
        return;
    }
    QPointer<DocumentEditorHost> self(this);
    m_backend->getVersion(version, [self, version](bool ok, const QString &content, const QString &error) {
        if (!self) {
            return;
        }
        if (!ok) {
            emit self->snapshotOperationFailed(error);
            return;
        }
        self->m_snapshotContents.insert(version, content);
        if (self->m_controller) {
            self->m_controller->selectSnapshot(version, content);
        }
    });
}

void DocumentEditorHost::handleSnapshotSelected() {
    if (!m_controller || !m_backend) {
        return;
    }
    // The list selects a version with the content its row holds, which is
    // empty until this host loaded it.
    const int version = m_controller->selectedSnapshotVersion();
    if (version > 0 && !m_snapshotContents.contains(version)) {
        loadSnapshotContent(version);
    }
}

QString DocumentEditorHost::requestSelectionAssist(
    const QString &provider,
    const QString &model,
    const QString &instruction,
    int maxTokens) {
    if (!m_controller) {
        return {};
    }
    cancelSelectionAssist();
    if (!m_chatSession) {
        m_controller->setAssistBusy(false);
        m_controller->setAssistError(QStringLiteral("Chat session is not attached."));
        return {};
    }

    const QString systemPrompt = m_controller->assistSystemPrompt();
    const QString userPrompt = m_controller->buildAssistPromptForInstruction(instruction);
    const QVariantList messages{
        QVariantMap{
            {QStringLiteral("role"), QStringLiteral("user")},
            {QStringLiteral("content"), userPrompt},
        },
    };

    m_controller->setAssistError({});
    m_controller->setAssistBusy(true);
    const QString requestId =
        m_chatSession->generateText(provider, model, systemPrompt, messages, maxTokens);
    if (requestId.isEmpty()) {
        m_controller->setAssistBusy(false);
        m_controller->setAssistError(QStringLiteral("Chat session is not connected."));
        emit assistFinished({}, false, QStringLiteral("Chat session is not connected."));
        return {};
    }
    m_activeAssistRequestId = requestId;
    return requestId;
}

void DocumentEditorHost::cancelSelectionAssist() {
    if (m_activeAssistRequestId.isEmpty()) {
        return;
    }
    const QString pendingId = std::exchange(m_activeAssistRequestId, {});
    if (m_chatSession) {
        m_chatSession->cancelGenerateText(pendingId);
    }
    if (m_controller) {
        m_controller->setAssistBusy(false);
    }
}

QString DocumentEditorHost::extractAssetId(const QString &embedSrc) {
    const QString trimmed = embedSrc.trimmed();
    if (trimmed.isEmpty()) {
        return {};
    }
    if (const auto parsed = parseResourceUri(trimmed); parsed.has_value()) {
        if (parsed->kind == ResourceKind::Asset && !parsed->id.isEmpty()) {
            return parsed->id;
        }
    }
    if (trimmed.startsWith(QStringLiteral("asset://"))) {
        return trimmed.mid(QStringLiteral("asset://").size()).trimmed();
    }
    if (isLowerHex32(trimmed)) {
        return trimmed;
    }
    return {};
}


void DocumentEditorHost::trackTask(nodetool::Task task) {
    m_inFlightTasks.erase(
        std::remove_if(
            m_inFlightTasks.begin(),
            m_inFlightTasks.end(),
            [](const nodetool::Task &existing) { return !existing.pending(); }),
        m_inFlightTasks.end());
    if (task.pending()) {
        m_inFlightTasks.push_back(std::move(task));
    }
}

void DocumentEditorHost::cancelAllTasks() {
    for (auto &task : m_inFlightTasks) {
        task.cancel();
    }
    m_inFlightTasks.clear();
}

void DocumentEditorHost::startWatch() {
    if (!m_backend || m_documentId.isEmpty()) {
        return;
    }
    QPointer<DocumentEditorHost> self(this);
    m_backend->watch([self](const BackendChange &change) {
        if (self) {
            self->handleBackendChange(change);
        }
    });
}

void DocumentEditorHost::handleBackendChange(const BackendChange &change) {
    if (change.deleted) {
        emit documentDeleted(m_documentId);
        return;
    }
    if (!m_backend || m_documentId.isEmpty()) {
        return;
    }
    QPointer<DocumentEditorHost> self(this);
    m_backend->load([self, writer = change.writerInstance](
                        bool ok, const BackendDocument &document, const QString & /*error*/) {
        if (!self || !ok || !self->m_controller) {
            return;
        }
        self->m_controller->handleExternalUpdate(
            document.updatedAt, document.markdown, writer, document.contentHash);
    });
}

void DocumentEditorHost::handleSaveRequest(
    const DocumentSaveRequest &request,
    SaveCompletion completion) {
    if (!m_backend) {
        if (completion) {
            DocumentSaveResult res;
            res.ok = false;
            res.retryable = false;
            res.error = QStringLiteral("No document backend attached.");
            completion(res);
        }
        return;
    }
    m_backend->save(
        request, m_controller ? m_controller->fileName() : QString{},
        [completion = std::move(completion)](const DocumentSaveResult &result) {
            if (completion) {
                completion(result);
            }
        });
}

void DocumentEditorHost::handleFetchLatest(FetchLatestCompletion completion) {
    if (!m_backend || m_documentId.isEmpty()) {
        if (completion) {
            DocumentFetchResult res;
            res.ok = false;
            res.error = QStringLiteral("No document open.");
            completion(res);
        }
        return;
    }
    m_backend->load([completion = std::move(completion)](
                        bool ok, const BackendDocument &document, const QString &error) {
        DocumentFetchResult out;
        out.ok = ok;
        if (ok) {
            out.updatedAt = document.updatedAt;
            out.markdown = document.markdown;
            out.contentHash = document.contentHash;
        } else {
            out.error = error;
        }
        if (completion) {
            completion(out);
        }
    });
}

void DocumentEditorHost::syncChatHostContext() {
    if (!m_chatSession || !m_controller) {
        return;
    }
    QVariantMap uiContext;
    uiContext.insert(QStringLiteral("source"), QStringLiteral("document_assistant"));
    uiContext.insert(
        QStringLiteral("document_edit_mode"),
        m_controller->directApply() ? QStringLiteral("direct") : QStringLiteral("staged"));

    if (!m_controller->documentId().isEmpty()) {
        QVariantMap focused;
        focused.insert(QStringLiteral("type"), QStringLiteral("document"));
        focused.insert(QStringLiteral("id"), m_controller->documentId());
        focused.insert(QStringLiteral("title"), m_controller->fileName());
        uiContext.insert(QStringLiteral("focused"), focused);
    }
    if (!m_controller->selectedText().isEmpty()) {
        uiContext.insert(
            QStringLiteral("selection"),
            QVariantMap{{QStringLiteral("text"), m_controller->selectedText()}});
    }

    QVariantMap hostContext = m_chatSession->property("hostContext").toMap();
    hostContext.insert(QStringLiteral("chat_source"), QStringLiteral("document_assistant"));
    hostContext.insert(QStringLiteral("ui_context"), uiContext);
    m_chatSession->setProperty("hostContext", hostContext);
}

void DocumentEditorHost::handleChatProposal(const QVariantMap &proposal) {
    if (!m_controller) {
        return;
    }
    const QString assetId = proposal.value(QStringLiteral("asset_id")).toString();
    if (!assetId.isEmpty() && !m_controller->documentId().isEmpty() &&
        assetId != m_controller->documentId()) {
        return;
    }
    m_controller->receiveProposal(
        proposal.value(QStringLiteral("proposal_id")).toString(),
        assetId,
        proposal.value(QStringLiteral("thread_id")).toString(),
        proposal.value(QStringLiteral("turn_id")).toString(),
        proposal.value(QStringLiteral("base_content")).toString(),
        proposal.value(QStringLiteral("proposed_content")).toString());
}

void DocumentEditorHost::handleChatTextGenerated(
    const QString &requestId,
    const QString &text,
    const QString &error) {
    if (requestId.isEmpty() || requestId != m_activeAssistRequestId) {
        return;
    }
    m_activeAssistRequestId.clear();
    if (!m_controller) {
        return;
    }
    m_controller->setAssistBusy(false);
    if (!error.isEmpty()) {
        m_controller->setAssistError(error);
        emit assistFinished(requestId, false, error);
        return;
    }
    m_controller->applyAssistReply(text);
    emit assistFinished(requestId, true, {});
}

void DocumentEditorHost::setRestoringState(bool restoring) {
    m_restoring = restoring;
    if (m_controller) {
        m_controller->setRestoring(restoring);
    }
}

void DocumentEditorHost::flushThen(
    const std::function<void()> &action,
    const std::function<void()> &onAborted) {
    if (!m_controller) {
        action();
        return;
    }
    const quint64 generation = m_generation;
    QPointer<DocumentEditorHost> self(this);
    // A version is made of the saved content, so the draft is saved first.
    // NOLINTNEXTLINE(clang-analyzer-cplusplus.NewDeleteLeaks): the std::function that flushAsync stores owns the copy of `action`
    m_controller->flushAsync([self, generation, action, onAborted](bool ok, const QString &error) {
        if (!self || self->m_generation != generation || !self->m_backend) {
            if (onAborted) {
                onAborted();
            }
            return;
        }
        if (!ok) {
            emit self->snapshotOperationFailed(error);
            if (onAborted) {
                onAborted();
            }
            return;
        }
        action();
    });
}

void DocumentEditorHost::handleCreateSnapshotRequested() {
    if (!m_backend || m_documentId.isEmpty()) {
        return;
    }
    QPointer<DocumentEditorHost> self(this);
    flushThen([self]() {
        self->m_backend->createVersion([self](bool ok, const QString &error) {
            if (!self) {
                return;
            }
            if (!ok) {
                emit self->snapshotOperationFailed(error);
                return;
            }
            self->refreshSnapshots();
        });
    });
}

void DocumentEditorHost::handleRenameSnapshotRequested(int version, const QString &name) {
    if (!m_backend || m_documentId.isEmpty()) {
        return;
    }
    QPointer<DocumentEditorHost> self(this);
    m_backend->renameVersion(version, name, [self](bool ok, const QString &error) {
        if (!self) {
            return;
        }
        if (!ok) {
            emit self->snapshotOperationFailed(error);
            return;
        }
        self->refreshSnapshots();
    });
}

void DocumentEditorHost::handleRestoreSnapshotRequested(int version) {
    if (!m_backend || m_documentId.isEmpty() || m_restoring) {
        return;
    }
    // Keep both primary editor modes read-only across flush, restore, and reload so
    // edits made during restoration cannot be silently discarded by open().
    setRestoringState(true);
    QPointer<DocumentEditorHost> self(this);
    flushThen(
        [self, version]() {
            if (self->m_controller) {
                self->m_controller->expectOwnWrite();
            }
            self->m_backend->restoreVersion(version, [self](bool ok, const QString &error) {
                if (!self) {
                    return;
                }
                if (!ok) {
                    if (self->m_controller) {
                        self->m_controller->cancelOwnWrite();
                    }
                    self->setRestoringState(false);
                    emit self->snapshotOperationFailed(error);
                    return;
                }
                // The restored content is the document now: load it again. This
                // replaces the backend, so nothing of it is used after this call.
                // open() clears restoring state when the reload settles.
                self->open(self->m_documentId, self->m_documentKind, self->m_markdownAsset);
                if (self->m_controller && self->m_controller->snapshotsMode()) {
                    self->refreshSnapshots();
                }
            });
        },
        [self]() {
            if (self) {
                self->setRestoringState(false);
            }
        });
}

void DocumentEditorHost::handleDeleteSnapshotRequested(int version) {
    if (!m_backend || m_documentId.isEmpty()) {
        return;
    }
    QPointer<DocumentEditorHost> self(this);
    m_backend->deleteVersion(version, [self, version](bool ok, const QString &error) {
        if (!self) {
            return;
        }
        if (!ok) {
            emit self->snapshotOperationFailed(error);
            return;
        }
        self->m_snapshotContents.remove(version);
        self->refreshSnapshots();
    });
}

}  // namespace nt::document_editor::host
