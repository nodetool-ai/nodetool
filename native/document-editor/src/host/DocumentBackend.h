#pragma once
// The persistence of one open document under DocumentEditorHost: where the
// Markdown is loaded from, saved to and watched, and where its versions live.
// DocumentEditorHost owns one backend for each open document and knows no
// storage detail itself.
//
// Two backends exist:
//   - DocumentKindBackend: a Markdown field inside a `DocumentKind` document
//     (Documents::load/save/watch, versions over the server session's tRPC).
//   - MarkdownAssetBackend: a `text/markdown` asset with a file in its project
//     folder and versions in `text_document_versions` (document editor PRD
//     R11, docs/plans/native-apps/daemon.md 7.8).

#include "model/DocumentAuxiliaryModels.h"
#include "model/DocumentSyncController.h"

#include <nodetool/core/result.h>
#include <nodetool/documents/documents.h>
#include <nodetool/media/media.h>
#include <nodetool/rows/rows.h>
#include <nodetool/session/session.h>

#include <QObject>
#include <QString>
#include <QVariantMap>

#include <functional>
#include <memory>
#include <optional>
#include <string>
#include <vector>

namespace nodetool::daemon {
class Client;
}

namespace nt::document_editor::host {

// One loaded state of a document. A value.
struct BackendDocument {
    QString fileName;
    QString markdown;
    // The compare-and-swap token of the next save.
    QString updatedAt;
    // The block ids of the last save as a JSON array of `{id, hash}`. Empty: none stored.
    QString knownBlocksJson;
    // Optional SHA-256 hex of the exact raw file bytes read (populated for Markdown assets).
    std::optional<QString> contentHash = std::nullopt;
};

// One change another writer made. A value.
struct BackendChange {
    bool deleted = false;
    // The writer when the backend knows it. Empty: unknown.
    QString writerInstance;
};

// Thread affinity: UI thread only. Every completion and the change handler run
// on the UI thread, at most once for each call, and never after the backend is
// destroyed: the destructor cancels every operation the backend started.
// A QObject only so that continuations can hold a QPointer. It has no parent:
// DocumentEditorHost owns it by std::unique_ptr.
class DocumentBackend : public QObject {
public:
    using Done = std::function<void(bool ok, const QString &error)>;
    using LoadDone = std::function<void(bool ok, const BackendDocument &document, const QString &error)>;
    using VersionsDone =
        std::function<void(bool ok, const std::vector<DocumentSnapshotEntry> &versions, const QString &error)>;
    using VersionDone = std::function<void(bool ok, const QString &content, const QString &error)>;
    using MetadataDone = std::function<void(const QVariantMap &metadata)>;
    using ChangeHandler = std::function<void(const BackendChange &change)>;

    DocumentBackend() = default;
    ~DocumentBackend() override = default;
    Q_DISABLE_COPY_MOVE(DocumentBackend)

    // The current content and its revision.
    virtual void load(LoadDone done) = 0;
    // One save of the draft. A stale `expectedUpdatedAt` answers
    // `conflict = true` with a null `latestMarkdown`, so DocumentSyncController
    // loads the latest state and merges (its reload path).
    virtual void save(const DocumentSaveRequest &request, const QString &fileName, SaveCompletion done) = 0;
    // Starts the watch, replacing an earlier one. The handler gets the writes
    // of other writers only: the backend drops the echo of its own writes.
    virtual void watch(ChangeHandler changed) = 0;
    // The row of the document. No call when the backend has none.
    virtual void metadata(MetadataDone done) = 0;

    // The versions, newest first, without their content.
    virtual void listVersions(VersionsDone done) = 0;
    virtual void getVersion(int version, VersionDone done) = 0;
    // A version of the saved content that the user asked for.
    virtual void createVersion(Done done) = 0;
    virtual void renameVersion(int version, const QString &name, Done done) = 0;
    virtual void deleteVersion(int version, Done done) = 0;
    // Makes a version the current content. The caller loads the document again.
    virtual void restoreVersion(int version, Done done) = 0;
};

// What a DocumentKindBackend works on. Immutable after the backend is made.
struct DocumentKindBackendOptions {
    nodetool::documents::DocumentKind kind = nodetool::documents::DocumentKind::Script;
    QString documentId;
    // DocumentSyncController::writerInstance of the editor, for the echo of its saves.
    QString editingInstance;
    // Shared: the host's service bundle and its backends use one instance.
    std::shared_ptr<nodetool::documents::Documents> documents;
    std::shared_ptr<nodetool::rows::Rows> rows;
    // Null without a server. The version actions call tRPC on it.
    std::shared_ptr<nodetool::session::ServerSession> session;
    // The version list of local services. Empty: none.
    std::function<nodetool::Op<nodetool::Bytes>(nodetool::documents::DocumentKind kind, std::string id)> versions;
    // Null without a daemon. With no server session, the version actions of a
    // kind that keeps versions call `documents.versions.v2` on it.
    std::shared_ptr<nodetool::daemon::Client> daemon;
    // Where completions run: the UI thread.
    std::shared_ptr<nodetool::Receiver> receiver;
};

// What a MarkdownAssetBackend works on. Immutable after the backend is made.
struct MarkdownAssetBackendOptions {
    QString assetId;
    // Shared: the host's service bundle and its backends use one instance.
    // `rows` answers the asset row, `media` the bytes of its file, and
    // `daemon` the writes, the versions and the asset change events.
    std::shared_ptr<nodetool::rows::Rows> rows;
    std::shared_ptr<nodetool::MediaStore> media;
    std::shared_ptr<nodetool::daemon::Client> daemon;
    // Where completions run: the UI thread.
    std::shared_ptr<nodetool::Receiver> receiver;
};

// Never null.
std::unique_ptr<DocumentBackend> makeDocumentKindBackend(DocumentKindBackendOptions options);
// Never null. A build with no daemon client answers every call with an error.
std::unique_ptr<DocumentBackend> makeMarkdownAssetBackend(MarkdownAssetBackendOptions options);

}  // namespace nt::document_editor::host
