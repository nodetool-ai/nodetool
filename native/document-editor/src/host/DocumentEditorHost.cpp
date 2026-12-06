#include "host/DocumentEditorHost.h"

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
#include <QCryptographicHash>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QJsonValue>
#include <QThread>
#include <QUuid>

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
using nodetool::documents::ChangeEvent;
using nodetool::documents::DocumentEnvelope;
using nodetool::documents::DocumentEvent;
using nodetool::documents::DocumentGrants;
using nodetool::documents::DocumentKind;
using nodetool::documents::Revision;
using nodetool::documents::SaveRequest;
using nodetool::documents::SaveResult;

constexpr auto kShutdownTimeout = std::chrono::seconds(2);

QByteArray bytesToQByteArray(const Bytes &bytes) {
    const auto view = bytes.view();
    if (view.empty()) {
        return {};
    }
    return QByteArray(
        reinterpret_cast<const char *>(view.data()),  // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): UTF-8 bytes
        static_cast<qsizetype>(view.size()));
}

Bytes qByteArrayToBytes(const QByteArray &data) {
    std::vector<std::byte> out(static_cast<std::size_t>(data.size()));
    if (!out.empty()) {
        std::memcpy(out.data(), data.constData(), out.size());
    }
    return Bytes(std::move(out));
}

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

QString generateMutationId() {
    return QUuid::createUuid().toString(QUuid::Id128).toLower();
}

QJsonArray knownBlocksToJsonArray(const QVector<KnownMarkdownBlock> &blocks) {
    QJsonArray arr;
    for (const auto &block : blocks) {
        QJsonObject obj;
        obj.insert(QStringLiteral("id"), block.id);
        if (block.hash.has_value()) {
            obj.insert(QStringLiteral("hash"), *block.hash);
        }
        if (block.text.has_value()) {
            obj.insert(QStringLiteral("text"), *block.text);
        }
        arr.append(obj);
    }
    return arr;
}

QString firstNonEmptyString(const QJsonObject &obj, std::initializer_list<const char *> keys) {
    for (const char *key : keys) {
        const QJsonValue value = obj.value(QLatin1String(key));
        if (value.isString()) {
            const QString str = value.toString();
            if (!str.isEmpty()) {
                return str;
            }
        }
    }
    return {};
}

QString serializeJsonArrayValue(const QJsonValue &value) {
    if (value.isArray()) {
        return QString::fromUtf8(QJsonDocument(value.toArray()).toJson(QJsonDocument::Compact));
    }
    if (value.isString()) {
        return value.toString();
    }
    return {};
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
    case DocumentKind::NativeGame:
        // openDocument refuses games, so no version list is asked for one.
        return {};
    }
    return QStringLiteral("script");
}

std::vector<DocumentSnapshotEntry> parseSnapshotsJson(const QByteArray &jsonBytes) {
    std::vector<DocumentSnapshotEntry> entries;
    const QJsonDocument doc = QJsonDocument::fromJson(jsonBytes);
    QJsonArray array;
    if (doc.isArray()) {
        array = doc.array();
    } else if (doc.isObject()) {
        const QJsonObject obj = doc.object();
        if (obj.value(QStringLiteral("versions")).isArray()) {
            array = obj.value(QStringLiteral("versions")).toArray();
        } else if (obj.value(QStringLiteral("snapshots")).isArray()) {
            array = obj.value(QStringLiteral("snapshots")).toArray();
        } else if (obj.value(QStringLiteral("items")).isArray()) {
            array = obj.value(QStringLiteral("items")).toArray();
        }
    }
    entries.reserve(static_cast<std::size_t>(array.size()));
    for (const QJsonValue &val : array) {
        if (!val.isObject()) {
            continue;
        }
        const QJsonObject item = val.toObject();
        DocumentSnapshotEntry entry;
        entry.version = item.value(QStringLiteral("version")).toInt(
            item.value(QStringLiteral("version_number")).toInt(0));
        entry.name = firstNonEmptyString(item, {"name", "description", "label"});
        entry.saveType = firstNonEmptyString(item, {"saveType", "save_type"});
        entry.createdAt = firstNonEmptyString(item, {"createdAt", "created_at"});
        entry.content = firstNonEmptyString(item, {"content", "markdown"});
        entries.push_back(std::move(entry));
    }
    return entries;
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
                        qEnvironmentVariable("NODETOOL_DAEMON") == QStringLiteral("1")));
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
        connect.want = {"documents.core.v1", "rows.read.v1", "changes.v1"};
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
        if (daemon->supports("settings.v1")) {
            services.settings = std::shared_ptr<nodetool::Settings>(nodetool::settings::module(daemon->moduleCall()));
        }
        if (daemon->supports("documents.versions.v1")) {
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
    detachChatSession();
    cancelAllTasks();
    m_watchSubscription = {};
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
    if (!m_documentId.isEmpty() && m_services.documents) {
        subscribeWatch();
    }
}

void DocumentEditorHost::detachServices() {
    ++m_generation;
    cancelAllTasks();
    m_watchSubscription = {};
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
    if (kind == DocumentKind::NativeGame) {
        emit documentOpenFailed(documentId,
                                QStringLiteral("The document editor does not open native games."));
        return;
    }
    ++m_generation;
    cancelAllTasks();
    m_watchSubscription = {};
    m_mediaLeases.clear();
    m_documentId = documentId;
    m_documentKind = kind;
    m_schemaVersion = 0;
    m_lastEnvelope = {};
    m_lastMutationKey.clear();
    m_lastMutationId.clear();

    if (!m_services.documents) {
        emit documentOpenFailed(documentId, QStringLiteral("No document backend attached."));
        return;
    }

    const quint64 generation = m_generation;
    QPointer<DocumentEditorHost> self(this);
    auto task = m_services.documents
                    ->load(kind, documentId.toStdString(), Priority::Interactive)
                    .then(m_receiver, [self, generation, documentId, kind](Result<DocumentEnvelope> res) {
                        if (!self || self->m_generation != generation) {
                            return;
                        }
                        if (!res) {
                            emit self->documentOpenFailed(
                                documentId, QString::fromStdString(res.error().message));
                            return;
                        }
                        const DocumentEnvelope &envelope = res.value();
                        self->m_schemaVersion = envelope.revision.schemaVersion;
                        const DecodedDocumentPayload payload = decodeEnvelope(
                            envelope, documentId + QStringLiteral(".md"));
                        self->m_lastEnvelope = payload.rawEnvelope;
                        self->m_documentId = documentId;
                        self->m_documentKind = kind;

                        if (self->m_controller) {
                            self->m_controller->loadDocument(
                                documentId,
                                payload.fileName,
                                payload.markdown,
                                payload.updatedAt,
                                payload.knownBlocksJson);
                        }
                        self->subscribeWatch();
                        self->syncChatHostContext();
                        emit self->documentOpened(documentId, payload.updatedAt);
                    });
    trackTask(std::move(task));
}

void DocumentEditorHost::closeDocument() {
    ++m_generation;
    cancelAllTasks();
    m_watchSubscription = {};
    m_mediaLeases.clear();
    m_documentId.clear();
    m_schemaVersion = 0;
    m_lastEnvelope = {};
    m_lastMutationKey.clear();
    m_lastMutationId.clear();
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
    if (!m_services.rows || m_documentId.isEmpty() || m_documentKind == DocumentKind::NativeGame) {
        return;
    }
    const QString docId = m_documentId;
    const quint64 generation = m_generation;
    QPointer<DocumentEditorHost> self(this);
    auto task = m_services.rows
                    ->get(rowKindFor(m_documentKind), docId.toStdString(), Priority::Default)
                    .then(m_receiver, [self, generation, docId](Result<Bytes> res) {
                        if (!self || self->m_generation != generation || !res) {
                            return;
                        }
                        const QJsonDocument doc =
                            QJsonDocument::fromJson(bytesToQByteArray(res.value()));
                        if (doc.isObject()) {
                            emit self->documentMetadataResolved(docId, doc.object().toVariantMap());
                        }
                    });
    trackTask(std::move(task));
}

void DocumentEditorHost::refreshSnapshots() {
    if (m_documentId.isEmpty() || m_documentKind == DocumentKind::NativeGame) {
        return;
    }
    const QString docId = m_documentId;
    const quint64 generation = m_generation;
    QPointer<DocumentEditorHost> self(this);

    QJsonObject input;
    input.insert(QStringLiteral("documentId"), docId);
    input.insert(QStringLiteral("documentType"), versionRouterFor(m_documentKind));
    const std::string inputJson =
        QJsonDocument(input).toJson(QJsonDocument::Compact).toStdString();

    if (m_services.session) {
        auto task =
            m_services.session
                ->callTrpc("versions.list", inputJson, false, Priority::Default)
                .then(m_receiver, [self, generation](Result<std::string> res) {
                    if (!self || self->m_generation != generation) {
                        return;
                    }
                    if (!res) {
                        emit self->snapshotOperationFailed(
                            QString::fromStdString(res.error().message));
                        return;
                    }
                    const auto entries =
                        parseSnapshotsJson(QByteArray::fromStdString(res.value()));
                    if (self->m_controller) {
                        self->m_controller->setSnapshotsList(entries);
                    }
                    emit self->snapshotsRefreshed(static_cast<int>(entries.size()));
                });
        trackTask(std::move(task));
        return;
    }

    if (m_services.versions) {
        auto task =
            m_services.versions(m_documentKind, docId.toStdString())
                .then(m_receiver, [self, generation](Result<Bytes> res) {
                    if (!self || self->m_generation != generation) {
                        return;
                    }
                    if (!res) {
                        emit self->snapshotOperationFailed(
                            QString::fromStdString(res.error().message));
                        return;
                    }
                    const auto entries = parseSnapshotsJson(bytesToQByteArray(res.value()));
                    if (self->m_controller) {
                        self->m_controller->setSnapshotsList(entries);
                    }
                    emit self->snapshotsRefreshed(static_cast<int>(entries.size()));
                });
        trackTask(std::move(task));
    }
}

void DocumentEditorHost::loadSnapshotContent(int version) {
    if (m_documentId.isEmpty() || version <= 0) {
        return;
    }
    const quint64 generation = m_generation;
    QPointer<DocumentEditorHost> self(this);

    QJsonObject input;
    input.insert(QStringLiteral("documentId"), m_documentId);
    input.insert(QStringLiteral("documentType"), versionRouterFor(m_documentKind));
    input.insert(QStringLiteral("version"), version);
    const std::string inputJson =
        QJsonDocument(input).toJson(QJsonDocument::Compact).toStdString();

    if (m_services.session) {
        auto task =
            m_services.session
                ->callTrpc("versions.get", inputJson, false, Priority::Interactive)
                .then(m_receiver, [self, generation, version](Result<std::string> res) {
                    if (!self || self->m_generation != generation) {
                        return;
                    }
                    if (!res) {
                        emit self->snapshotOperationFailed(
                            QString::fromStdString(res.error().message));
                        return;
                    }
                    const QJsonDocument doc =
                        QJsonDocument::fromJson(QByteArray::fromStdString(res.value()));
                    const QString content =
                        doc.isObject()
                            ? firstNonEmptyString(doc.object(), {"content", "markdown"})
                            : QString{};
                    if (self->m_controller) {
                        self->m_controller->selectSnapshot(version, content);
                    }
                });
        trackTask(std::move(task));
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

DocumentEditorHost::DecodedDocumentPayload DocumentEditorHost::decodeEnvelope(
    const DocumentEnvelope &envelope,
    const QString &fallbackName) {
    DecodedDocumentPayload payload;
    payload.updatedAt = QString::fromStdString(envelope.revision.updatedAt);

    const QJsonDocument doc = QJsonDocument::fromJson(bytesToQByteArray(envelope.body));
    if (!doc.isObject()) {
        payload.fileName = fallbackName;
        return payload;
    }

    const QJsonObject root = doc.object();
    payload.rawEnvelope = root;
    payload.fileName = firstNonEmptyString(root, {"fileName", "file_name", "name", "title"});
    if (payload.fileName.isEmpty()) {
        payload.fileName = fallbackName;
    }
    if (payload.updatedAt.isEmpty()) {
        payload.updatedAt = firstNonEmptyString(root, {"updatedAt", "updated_at"});
    }

    // Prefer structured Script document.setup.markdown, then document.markdown,
    // then top-level markdown/content/body.
    if (root.value(QStringLiteral("document")).isObject()) {
        const QJsonObject docObj = root.value(QStringLiteral("document")).toObject();
        if (docObj.value(QStringLiteral("setup")).isObject()) {
            const QJsonObject setupObj = docObj.value(QStringLiteral("setup")).toObject();
            if (setupObj.value(QStringLiteral("markdown")).isString()) {
                payload.markdown = setupObj.value(QStringLiteral("markdown")).toString();
            } else if (setupObj.value(QStringLiteral("content")).isString()) {
                payload.markdown = setupObj.value(QStringLiteral("content")).toString();
            }
            if (setupObj.contains(QStringLiteral("knownBlocks"))) {
                payload.knownBlocksJson =
                    serializeJsonArrayValue(setupObj.value(QStringLiteral("knownBlocks")));
            } else if (setupObj.contains(QStringLiteral("known_blocks"))) {
                payload.knownBlocksJson =
                    serializeJsonArrayValue(setupObj.value(QStringLiteral("known_blocks")));
            }
        }
        if (payload.markdown.isEmpty() && docObj.value(QStringLiteral("markdown")).isString()) {
            payload.markdown = docObj.value(QStringLiteral("markdown")).toString();
        }
    }
    if (payload.markdown.isEmpty()) {
        if (root.value(QStringLiteral("markdown")).isString()) {
            payload.markdown = root.value(QStringLiteral("markdown")).toString();
        } else if (root.value(QStringLiteral("content")).isString()) {
            payload.markdown = root.value(QStringLiteral("content")).toString();
        } else if (root.value(QStringLiteral("body")).isString()) {
            payload.markdown = root.value(QStringLiteral("body")).toString();
        }
    }
    if (payload.knownBlocksJson.isEmpty()) {
        if (root.contains(QStringLiteral("knownBlocks"))) {
            payload.knownBlocksJson =
                serializeJsonArrayValue(root.value(QStringLiteral("knownBlocks")));
        } else if (root.contains(QStringLiteral("known_blocks"))) {
            payload.knownBlocksJson =
                serializeJsonArrayValue(root.value(QStringLiteral("known_blocks")));
        }
    }
    return payload;
}

Bytes DocumentEditorHost::encodeSaveBody(
    DocumentKind kind,
    const QJsonObject &baseEnvelope,
    const QString &fileName,
    const DocumentSaveRequest &request) {
    QJsonObject body;
    const QJsonArray knownBlocks = knownBlocksToJsonArray(request.knownBlocks);

    if (kind == DocumentKind::Script) {
        if (!fileName.isEmpty()) {
            body.insert(QStringLiteral("name"), fileName);
        }
        QJsonObject scriptDoc = baseEnvelope.value(QStringLiteral("document")).isObject()
                                    ? baseEnvelope.value(QStringLiteral("document")).toObject()
                                    : QJsonObject{};
        if (!scriptDoc.contains(QStringLiteral("cast"))) {
            scriptDoc.insert(QStringLiteral("cast"), QJsonArray{});
        }
        if (!scriptDoc.contains(QStringLiteral("sections"))) {
            scriptDoc.insert(QStringLiteral("sections"), QJsonArray{});
        }
        QJsonObject setup = scriptDoc.value(QStringLiteral("setup")).isObject()
                                ? scriptDoc.value(QStringLiteral("setup")).toObject()
                                : QJsonObject{};
        if (!setup.contains(QStringLiteral("stage"))) {
            setup.insert(QStringLiteral("stage"), QStringLiteral("done"));
        }
        setup.insert(QStringLiteral("markdown"), request.markdown);
        setup.insert(QStringLiteral("knownBlocks"), knownBlocks);
        scriptDoc.insert(QStringLiteral("setup"), setup);
        body.insert(QStringLiteral("document"), scriptDoc);
    } else {
        body = baseEnvelope;
        if (!fileName.isEmpty()) {
            body.insert(QStringLiteral("name"), fileName);
        }
        body.insert(QStringLiteral("markdown"), request.markdown);
        body.insert(QStringLiteral("knownBlocks"), knownBlocks);
    }

    return qByteArrayToBytes(QJsonDocument(body).toJson(QJsonDocument::Compact));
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

nodetool::rows::Kind DocumentEditorHost::rowKindFor(DocumentKind kind) noexcept {
    switch (kind) {
    case DocumentKind::Workflow:
        return nodetool::rows::Kind::Workflow;
    case DocumentKind::Script:
        return nodetool::rows::Kind::Script;
    case DocumentKind::Storyboard:
        return nodetool::rows::Kind::Storyboard;
    case DocumentKind::ImageDocument:
        return nodetool::rows::Kind::ImageDocument;
    case DocumentKind::Timeline:
        return nodetool::rows::Kind::Timeline;
    case DocumentKind::NativeGame:
        // Rows has no game kind. openDocument refuses games, and
        // refreshDocumentMetadata never asks for one.
        break;
    }
    return nodetool::rows::Kind::Script;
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

void DocumentEditorHost::subscribeWatch() {
    m_watchSubscription = {};
    if (!m_services.documents || m_documentId.isEmpty() || !m_receiver) {
        return;
    }
    const quint64 generation = m_generation;
    QPointer<DocumentEditorHost> self(this);
    m_watchSubscription = m_services.documents->watch(
        m_documentKind,
        m_documentId.toStdString(),
        m_receiver,
        [self, generation](const DocumentEvent &event) {
            if (!self || self->m_generation != generation) {
                return;
            }
            self->handleWatchEvent(event);
        });
}

void DocumentEditorHost::handleWatchEvent(const DocumentEvent &event) {
    if (event.kind != m_documentKind) {
        return;
    }
    if (!event.id.empty() && QString::fromStdString(event.id) != m_documentId) {
        return;
    }
    if (event.event == ChangeEvent::Deleted) {
        emit documentDeleted(m_documentId);
        return;
    }
    // Suppress own-write echoes.
    if (!event.writerInstance.empty()) {
        if (m_services.documents && event.writerInstance == m_services.documents->instanceId()) {
            return;
        }
        if (m_controller && m_controller->syncController() &&
            QString::fromStdString(event.writerInstance) ==
                m_controller->syncController()->writerInstance()) {
            return;
        }
    }
    if (!m_services.documents || m_documentId.isEmpty()) {
        return;
    }

    const quint64 generation = m_generation;
    const QString writerInstance = QString::fromStdString(event.writerInstance);
    QPointer<DocumentEditorHost> self(this);
    auto task =
        m_services.documents
            ->load(m_documentKind, m_documentId.toStdString(), Priority::Interactive)
            .then(m_receiver, [self, generation, writerInstance](Result<DocumentEnvelope> res) {
                if (!self || self->m_generation != generation || !res) {
                    return;
                }
                const DocumentEnvelope &envelope = res.value();
                self->m_schemaVersion = envelope.revision.schemaVersion;
                const DecodedDocumentPayload payload =
                    decodeEnvelope(envelope, self->m_controller ? self->m_controller->fileName()
                                                                : QString{});
                self->m_lastEnvelope = payload.rawEnvelope;
                if (self->m_controller) {
                    self->m_controller->handleExternalUpdate(
                        payload.updatedAt, payload.markdown, writerInstance);
                }
            });
    trackTask(std::move(task));
}

void DocumentEditorHost::handleSaveRequest(
    const DocumentSaveRequest &request,
    SaveCompletion completion) {
    if (!m_services.documents) {
        if (completion) {
            DocumentSaveResult res;
            res.ok = false;
            res.retryable = false;
            res.error = QStringLiteral("No document backend attached.");
            completion(res);
        }
        return;
    }

    // Keep mutationId stable across retries of the exact same save payload.
    const QByteArray payloadHash = QCryptographicHash::hash(
        (request.documentId + QLatin1Char('\0') + request.expectedUpdatedAt + QLatin1Char('\0') +
         request.markdown)
            .toUtf8(),
        QCryptographicHash::Sha256);
    const QString mutationKey = QString::fromLatin1(payloadHash.toHex());
    if (mutationKey != m_lastMutationKey || m_lastMutationId.isEmpty()) {
        m_lastMutationKey = mutationKey;
        m_lastMutationId = generateMutationId();
    }

    SaveRequest saveReq;
    saveReq.kind = m_documentKind;
    saveReq.id = request.documentId.toStdString();
    saveReq.mutationId = m_lastMutationId.toStdString();
    saveReq.base = Revision{request.expectedUpdatedAt.toStdString(), m_schemaVersion};
    const QString fileName = m_controller ? m_controller->fileName() : QString{};
    saveReq.body = encodeSaveBody(m_documentKind, m_lastEnvelope, fileName, request);
    saveReq.editingInstance = request.writerInstance.toStdString();

    const quint64 generation = m_generation;
    QPointer<DocumentEditorHost> self(this);
    auto task =
        m_services.documents->save(std::move(saveReq))
            .then(m_receiver, [self, generation, completion = std::move(completion)](
                                  Result<SaveResult> res) mutable {
                if (!self || self->m_generation != generation) {
                    return;
                }
                DocumentSaveResult out;
                if (res) {
                    const SaveResult &saved = res.value();
                    self->m_schemaVersion = saved.revision.schemaVersion;
                    self->m_lastMutationKey.clear();
                    self->m_lastMutationId.clear();
                    out.ok = true;
                    out.updatedAt = QString::fromStdString(saved.revision.updatedAt);
                } else {
                    const Error &err = res.error();
                    out.ok = false;
                    out.conflict = (err.code == Errc::Conflict);
                    out.retryable = err.retryable;
                    out.updatedAt = out.conflict ? QString::fromStdString(err.subject) : QString{};
                    // Leave latestMarkdown null on conflict so DocumentSyncController
                    // fetches the latest document via FetchLatestCallback.
                    out.latestMarkdown = QString{};
                    out.error = QString::fromStdString(err.message);
                }
                if (completion) {
                    completion(out);
                }
            });
    trackTask(std::move(task));
}

void DocumentEditorHost::handleFetchLatest(FetchLatestCompletion completion) {
    if (!m_services.documents || m_documentId.isEmpty()) {
        if (completion) {
            DocumentFetchResult res;
            res.ok = false;
            res.error = QStringLiteral("No document open.");
            completion(res);
        }
        return;
    }

    const quint64 generation = m_generation;
    QPointer<DocumentEditorHost> self(this);
    auto task =
        m_services.documents
            ->load(m_documentKind, m_documentId.toStdString(), Priority::Interactive)
            .then(m_receiver, [self, generation, completion = std::move(completion)](
                                  Result<DocumentEnvelope> res) mutable {
                if (!self || self->m_generation != generation) {
                    return;
                }
                DocumentFetchResult out;
                if (!res) {
                    out.ok = false;
                    out.error = QString::fromStdString(res.error().message);
                } else {
                    const DocumentEnvelope &envelope = res.value();
                    self->m_schemaVersion = envelope.revision.schemaVersion;
                    const DecodedDocumentPayload payload =
                        decodeEnvelope(envelope, self->m_controller ? self->m_controller->fileName()
                                                                    : QString{});
                    self->m_lastEnvelope = payload.rawEnvelope;
                    out.ok = true;
                    out.updatedAt = payload.updatedAt;
                    out.markdown = payload.markdown;
                }
                if (completion) {
                    completion(out);
                }
            });
    trackTask(std::move(task));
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

void DocumentEditorHost::handleCreateSnapshotRequested() {
    if (!m_services.session || m_documentId.isEmpty()) {
        return;
    }
    QJsonObject input;
    input.insert(QStringLiteral("documentId"), m_documentId);
    input.insert(QStringLiteral("documentType"), versionRouterFor(m_documentKind));
    input.insert(QStringLiteral("saveType"), QStringLiteral("checkpoint"));
    const quint64 generation = m_generation;
    QPointer<DocumentEditorHost> self(this);
    auto task =
        m_services.session
            ->callTrpc(
                "versions.create",
                QJsonDocument(input).toJson(QJsonDocument::Compact).toStdString(),
                true,
                Priority::Interactive)
            .then(m_receiver, [self, generation](Result<std::string> res) {
                if (!self || self->m_generation != generation) {
                    return;
                }
                if (!res) {
                    emit self->snapshotOperationFailed(
                        QString::fromStdString(res.error().message));
                    return;
                }
                self->refreshSnapshots();
            });
    trackTask(std::move(task));
}

void DocumentEditorHost::handleRenameSnapshotRequested(int version, const QString &name) {
    if (!m_services.session || m_documentId.isEmpty()) {
        return;
    }
    QJsonObject input;
    input.insert(QStringLiteral("documentId"), m_documentId);
    input.insert(QStringLiteral("documentType"), versionRouterFor(m_documentKind));
    input.insert(QStringLiteral("version"), version);
    input.insert(QStringLiteral("name"), name);
    const quint64 generation = m_generation;
    QPointer<DocumentEditorHost> self(this);
    auto task =
        m_services.session
            ->callTrpc(
                "versions.rename",
                QJsonDocument(input).toJson(QJsonDocument::Compact).toStdString(),
                true,
                Priority::Interactive)
            .then(m_receiver, [self, generation](Result<std::string> res) {
                if (!self || self->m_generation != generation) {
                    return;
                }
                if (!res) {
                    emit self->snapshotOperationFailed(
                        QString::fromStdString(res.error().message));
                    return;
                }
                self->refreshSnapshots();
            });
    trackTask(std::move(task));
}

void DocumentEditorHost::handleRestoreSnapshotRequested(int version) {
    if (!m_services.session || m_documentId.isEmpty()) {
        return;
    }
    if (m_controller) {
        m_controller->expectOwnWrite();
    }
    QJsonObject input;
    input.insert(QStringLiteral("documentId"), m_documentId);
    input.insert(QStringLiteral("documentType"), versionRouterFor(m_documentKind));
    input.insert(QStringLiteral("version"), version);
    const quint64 generation = m_generation;
    QPointer<DocumentEditorHost> self(this);
    auto task =
        m_services.session
            ->callTrpc(
                "versions.restore",
                QJsonDocument(input).toJson(QJsonDocument::Compact).toStdString(),
                true,
                Priority::Interactive)
            .then(m_receiver, [self, generation](Result<std::string> res) {
                if (!self || self->m_generation != generation) {
                    return;
                }
                if (!res) {
                    if (self->m_controller) {
                        self->m_controller->cancelOwnWrite();
                    }
                    emit self->snapshotOperationFailed(
                        QString::fromStdString(res.error().message));
                    return;
                }
                self->openDocument(self->m_documentId, self->m_documentKind);
            });
    trackTask(std::move(task));
}

void DocumentEditorHost::handleDeleteSnapshotRequested(int version) {
    if (!m_services.session || m_documentId.isEmpty()) {
        return;
    }
    QJsonObject input;
    input.insert(QStringLiteral("documentId"), m_documentId);
    input.insert(QStringLiteral("documentType"), versionRouterFor(m_documentKind));
    input.insert(QStringLiteral("version"), version);
    const quint64 generation = m_generation;
    QPointer<DocumentEditorHost> self(this);
    auto task =
        m_services.session
            ->callTrpc(
                "versions.delete",
                QJsonDocument(input).toJson(QJsonDocument::Compact).toStdString(),
                true,
                Priority::Interactive)
            .then(m_receiver, [self, generation](Result<std::string> res) {
                if (!self || self->m_generation != generation) {
                    return;
                }
                if (!res) {
                    emit self->snapshotOperationFailed(
                        QString::fromStdString(res.error().message));
                    return;
                }
                self->refreshSnapshots();
            });
    trackTask(std::move(task));
}

}  // namespace nt::document_editor::host
