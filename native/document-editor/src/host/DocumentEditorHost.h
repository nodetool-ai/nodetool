#pragma once
// Native host adapter connecting NodeTool.DocumentEditor's DocumentController
// and DocumentSyncController to the feat/host-native persistence, media, rows,
// and chat stack:
//   - nodetool::documents::Documents (local Datastore or remote ServerSession)
//   - nodetool::rows::Rows (document and asset metadata)
//   - nodetool::MediaStore (asset/image/embed previews)
//   - nt::chat::ChatSession (nodetool_net generate_text assist and
//     document_proposal reconciliation)
//
// Thread affinity: UI thread only. Never blocks or calls .wait() on the UI
// thread; all backend Op<T> completions and Subscriptions are marshaled back
// via a receiver-owned QObject anchor (destroyed via deleteLater()).

#include "host/DocumentBackend.h"
#include "model/DocumentController.h"

#include <nodetool/core/lane.h>
#include <nodetool/core/result.h>
#include <nodetool/datastore/datastore.h>
#include <nodetool/documents/documents.h>
#include <nodetool/media/local.h>
#include <nodetool/media/media.h>
#include <nodetool/rows/rows.h>
#include <nodetool/session/session.h>
#include <nodetool/settings/settings.h>

#include <QHash>
#include <QJsonObject>
#include <QObject>
#include <QPointer>
#include <QString>
#include <QVariantMap>

#include <chrono>
#include <cstdint>
#include <filesystem>
#include <functional>
#include <memory>
#include <string>
#include <vector>

namespace nodetool::qt {
class Receiver;
}

namespace nt::chat {
class ChatSession;
}

namespace nodetool::daemon {
class Client;
}

namespace nt::document_editor::host {

// Who owns the local database (docs/plans/native-apps/daemon.md, section 3).
// InProcess: the factory opens the Datastore and holds writer.lock.
// Daemon: nodetool-daemon holds both, and the editor is one of its clients.
// Auto: Daemon unless NODETOOL_DAEMON=0 selects InProcess.
enum class LocalOwner : std::uint8_t { Auto, InProcess, Daemon };

// Immutable options for opening local Datastore-backed host services.
struct LocalDocumentHostOptions {
    LocalOwner owner = LocalOwner::Auto;
    std::filesystem::path dataDir;
    std::filesystem::path database;
    std::filesystem::path writeModuleDir;
    std::filesystem::path readModuleDir;
    std::vector<std::uint8_t> writeBytecode;
    std::string writeManifest;
    std::vector<std::uint8_t> readBytecode;
    std::string readManifest;
    std::string userId = "1";
    std::string projectId = "default";
    // The folders of the projects. They are media roots too: the file of a
    // Markdown asset is read from the one that holds the `workspace_path` of
    // its row (openMarkdownAsset).
    std::vector<std::filesystem::path> projectFolders;
    std::vector<std::filesystem::path> mediaRoots;
    std::string instanceId;
    std::string appName = "nodetool-document-editor";
    // Optional pre-opened Datastore to share across domains. When supplied,
    // ownsDatastoreShutdown controls whether DocumentEditorHost shuts it down.
    std::shared_ptr<nodetool::datastore::Datastore> datastore;
    bool ownsDatastoreShutdown = false;
    std::function<nodetool::Result<nodetool::media::local::ResolvedFile>(
        const nodetool::MediaRef &, nodetool::MediaUse, std::stop_token)>
        resolveAsset;
    std::function<nodetool::Result<nodetool::media::local::ResolvedFile>(
        const nodetool::MediaRef &, std::stop_token)>
        resolvePackage;
};

// Immutable options for opening remote ServerSession-backed host services.
struct RemoteDocumentHostOptions {
    std::string baseUrl;
    std::string token;
    std::string accountKey;
    std::string expectedInstance;
    std::string ownerId = "1";
    std::string projectId = "default";
    std::filesystem::path cacheRoot;
    std::vector<std::filesystem::path> sharedFolders;
    nodetool::session::Authorizer authorizer;
    unsigned connections = 6;
    // Optional pre-built ServerSession shared across domains.
    std::shared_ptr<nodetool::session::ServerSession> session;
    bool ownsSessionShutdown = true;
};

// Bundle of host facades attached to a DocumentEditorHost.
// Shared pointers allow multiple domains (documents, rows, media, session) to
// share a single Datastore or ServerSession while DocumentEditorHost retires
// owned facades asynchronously off the UI thread.
struct DocumentHostServices {
    std::shared_ptr<nodetool::documents::Documents> documents;
    std::shared_ptr<nodetool::rows::Rows> rows;
    std::shared_ptr<nodetool::MediaStore> media;
    // Null when the daemon owns the database.
    std::shared_ptr<nodetool::datastore::Datastore> datastore;
    std::shared_ptr<nodetool::session::ServerSession> session;
    // Daemon mode only: the settings of the database, and the one connection
    // the documents, rows and settings backends share (daemon.md 11.2).
    std::shared_ptr<nodetool::Settings> settings;
    std::shared_ptr<nodetool::daemon::Client> daemon;
    // The versions of one document as the read module's JSON, for local
    // services. Empty: the backend has no version list. Thread-safe: it only
    // starts an operation on the backend.
    std::function<nodetool::Op<nodetool::Bytes>(nodetool::documents::DocumentKind kind, std::string id)> versions;
    bool ownsDaemonShutdown = false;
    bool ownsDocumentsShutdown = false;
    bool ownsRowsShutdown = false;
    bool ownsMediaShutdown = false;
    bool ownsDatastoreShutdown = false;
    bool ownsSessionShutdown = false;
};

// Opens a local DocumentHostServices bundle: on a Datastore of this process,
// or on nodetool-daemon (LocalDocumentHostOptions::owner). The daemon case
// blocks for the daemon's start, for up to 10 s.
nodetool::Result<DocumentHostServices> openLocalDocumentServices(LocalDocumentHostOptions options);

// Opens a remote ServerSession-backed DocumentHostServices bundle.
nodetool::Result<DocumentHostServices> openRemoteDocumentServices(RemoteDocumentHostOptions options);

// Shuts down owned facades in `services` asynchronously on a helper thread
// when QCoreApplication is active (joining on QCoreApplication::destroyed), or
// synchronously when no QCoreApplication exists. Safe on the UI thread.
void retireDocumentHostServicesAsync(DocumentHostServices services);

// Connects DocumentController and DocumentSyncController to the native host
// stack (Documents, Rows, MediaStore, ChatSession). The persistence of the
// open document is behind a DocumentBackend (DocumentBackend.h), which this
// class owns: one for a `DocumentKind` document, one for a Markdown asset.
// Thread affinity: UI thread only.
class DocumentEditorHost : public QObject {
    Q_OBJECT

public:
    explicit DocumentEditorHost(DocumentController *controller, QObject *parent = nullptr);
    ~DocumentEditorHost() override;
    Q_DISABLE_COPY_MOVE(DocumentEditorHost)

    // Attaches persistence, rows, and media services. Retires any previously
    // owned services asynchronously off the UI thread.
    void attachServices(DocumentHostServices services);
    void detachServices();

    // Attaches a ChatSession (backed by nodetool_net) for before-send flush,
    // ui_context sync, document_proposal reconciliation, and generate_text
    // inline selection assist.
    void attachChatSession(nt::chat::ChatSession *chatSession);
    void detachChatSession();

    // Opens a document asynchronously from Documents::load and subscribes to
    // Documents::watch live updates.
    void openDocument(
        const QString &documentId,
        nodetool::documents::DocumentKind kind = nodetool::documents::DocumentKind::Script);
    // Opens a Markdown document as Node models it: a `text/markdown` asset
    // with a file in its project folder and versions in
    // `text_document_versions` (document editor PRD R11). Needs local services
    // on the daemon with `assets.text.v1`, and a media store that reads the
    // file: one whose media roots hold the project folder
    // (LocalDocumentHostOptions::projectFolders), or one that resolves the
    // asset (resolveAsset). `assetId` is the full id or its 12-character prefix.
    void openMarkdownAsset(const QString &assetId);
    void closeDocument();

    // Resolves an embed/image asset preview via Rows::get(Asset) and
    // MediaStore::acquire(). Accepts `asset://<id>`, `nodetool://asset/<id>`,
    // or a raw 32-hex asset ID.
    void resolveEmbedPreview(const QString &embedSrc);

    // Refreshes document metadata via Rows::get().
    void refreshDocumentMetadata();

    // Refreshes the version list from the backend of the open document.
    void refreshSnapshots();
    // Loads the content of one version and selects it in the controller.
    void loadSnapshotContent(int version);

    // Triggers inline selection assist via ChatSession::generateText().
    // Returns the request ID, or empty string if disconnected/unavailable.
    QString requestSelectionAssist(
        const QString &provider,
        const QString &model,
        const QString &instruction,
        int maxTokens = 2000);
    void cancelSelectionAssist();

    QString documentId() const { return m_documentId; }
    nodetool::documents::DocumentKind documentKind() const noexcept { return m_documentKind; }
    // True when the open document is a Markdown asset. documentKind() says nothing then.
    bool isMarkdownAsset() const noexcept { return m_markdownAsset; }
    bool isOpen() const noexcept { return !m_documentId.isEmpty(); }
    QString activeAssistRequestId() const { return m_activeAssistRequestId; }

signals:
    void documentOpened(const QString &documentId, const QString &updatedAt);
    void documentOpenFailed(const QString &documentId, const QString &error);
    void documentDeleted(const QString &documentId);
    void documentMetadataResolved(const QString &documentId, const QVariantMap &metadata);
    void embedMetadataResolved(
        const QString &assetId,
        const QString &name,
        const QString &contentType,
        const QVariantMap &metadata);
    void embedMediaResolved(
        const QString &assetId,
        const QString &localPath,
        const QString &contentType,
        qint64 byteSize);
    void embedMediaFailed(const QString &assetId, const QString &error);
    void snapshotsRefreshed(int count);
    void snapshotOperationFailed(const QString &error);
    void assistFinished(const QString &requestId, bool ok, const QString &error);

private:
    static QString extractAssetId(const QString &embedSrc);

    void open(const QString &documentId, nodetool::documents::DocumentKind kind, bool markdownAsset);
    // A backend for the open document on the attached services. Never null.
    std::unique_ptr<DocumentBackend> makeBackend() const;
    void trackTask(nodetool::Task task);
    void cancelAllTasks();
    void startWatch();
    void handleBackendChange(const BackendChange &change);
    void handleSnapshotSelected();
    void setRestoringState(bool restoring);
    // Saves the draft, then runs `action`. A failed save reports snapshotOperationFailed.
    void flushThen(
        const std::function<void()> &action,
        const std::function<void()> &onAborted = {});
    void handleSaveRequest(const DocumentSaveRequest &request, SaveCompletion completion);
    void handleFetchLatest(FetchLatestCompletion completion);
    void syncChatHostContext();
    void handleChatProposal(const QVariantMap &proposal);
    void handleChatTextGenerated(
        const QString &requestId,
        const QString &text,
        const QString &error);
    void handleCreateSnapshotRequested();
    void handleRenameSnapshotRequested(int version, const QString &name);
    void handleRestoreSnapshotRequested(int version);
    void handleDeleteSnapshotRequested(int version);

    QPointer<DocumentController> m_controller;
    QPointer<nt::chat::ChatSession> m_chatSession;

    // Receiver-owned QObject anchor destroyed via deleteLater() in destructor
    // so cross-thread queued invocations never touch a destroyed host.
    QObject *m_receiverAnchor = nullptr;
    // Shared with nodetool::Op::then and Subscription watch callbacks.
    std::shared_ptr<nodetool::qt::Receiver> m_receiver;

    DocumentHostServices m_services;
    // The persistence of the open document. Null while none is open. Replaced
    // on every open, so its completions never outlive the document.
    std::unique_ptr<DocumentBackend> m_backend;
    std::vector<nodetool::Task> m_inFlightTasks;
    QHash<QString, std::shared_ptr<nodetool::MediaLease>> m_mediaLeases;

    QString m_documentId;
    nodetool::documents::DocumentKind m_documentKind = nodetool::documents::DocumentKind::Script;
    bool m_markdownAsset = false;
    bool m_restoring = false;
    // The content of the versions this host loaded, by version number.
    QHash<int, QString> m_snapshotContents;
    quint64 m_generation = 0;

    QString m_activeAssistRequestId;
    std::vector<QMetaObject::Connection> m_controllerConnections;
    std::vector<QMetaObject::Connection> m_chatConnections;
};

}  // namespace nt::document_editor::host
